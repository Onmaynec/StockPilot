BEGIN;
CREATE TABLE IF NOT EXISTS master_entries (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK(kind IN ('category','manufacturer','brand','unit','zone_type','bin_type')),
    name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 150),
    parent_id uuid REFERENCES master_entries(id),
    active boolean NOT NULL DEFAULT true,
    CHECK(parent_id IS NULL OR kind='category')
);
CREATE UNIQUE INDEX IF NOT EXISTS master_entry_name ON master_entries
    (kind,coalesce(parent_id,'00000000-0000-0000-0000-000000000000'::uuid),lower(name));
ALTER TABLE products ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES master_entries(id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS manufacturer_id uuid REFERENCES master_entries(id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS brand_id uuid REFERENCES master_entries(id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS weight_g integer CHECK(weight_g>=0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS length_mm integer CHECK(length_mm>=0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS width_mm integer CHECK(width_mm>=0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS height_mm integer CHECK(height_mm>=0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS min_stock integer CHECK(min_stock>=0);
ALTER TABLE products ADD COLUMN IF NOT EXISTS max_stock integer CHECK(max_stock>=0 AND (min_stock IS NULL OR max_stock>=min_stock));
ALTER TABLE products ADD COLUMN IF NOT EXISTS pack_units jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE products ADD COLUMN IF NOT EXISTS photo_data text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS mdm_revision bigint NOT NULL DEFAULT 1;
CREATE TABLE IF NOT EXISTS product_aliases (
    barcode text PRIMARY KEY CHECK(length(btrim(barcode)) BETWEEN 1 AND 100),
    product_id uuid NOT NULL REFERENCES products(id),
    active boolean NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS aliases_product ON product_aliases(product_id);
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS contact text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS address text;
ALTER TABLE zones ADD COLUMN IF NOT EXISTS type_id uuid REFERENCES master_entries(id);
ALTER TABLE bins ADD COLUMN IF NOT EXISTS type_id uuid REFERENCES master_entries(id);
ALTER TABLE bins ADD COLUMN IF NOT EXISTS capacity integer CHECK(capacity>=0);

-- Reserve aliases even when inactive. Serialize code assignments across both tables;
-- older clients and CSV import cannot accidentally take another product's alias.
CREATE OR REPLACE FUNCTION master_product_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' THEN
        NEW.mdm_revision := OLD.mdm_revision+1;
        IF NEW.sku=OLD.sku AND NEW.barcode IS NOT DISTINCT FROM OLD.barcode THEN RETURN NEW; END IF;
    END IF;
    PERFORM pg_advisory_xact_lock(731901101);
    IF EXISTS(SELECT 1 FROM product_aliases a WHERE a.barcode IN (NEW.sku,NEW.barcode) AND a.product_id<>NEW.id) THEN
        RAISE unique_violation USING MESSAGE='Code reserved by another product';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS master_product_guard_trigger ON products;
CREATE TRIGGER master_product_guard_trigger BEFORE INSERT OR UPDATE ON products FOR EACH ROW EXECUTE FUNCTION master_product_guard();
CREATE OR REPLACE FUNCTION master_alias_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(731901101);
    IF TG_OP='UPDATE' AND (NEW.barcode<>OLD.barcode OR NEW.product_id<>OLD.product_id) THEN
        RAISE unique_violation USING MESSAGE='Alias ownership is immutable';
    END IF;
    IF EXISTS(SELECT 1 FROM products p WHERE (p.sku=NEW.barcode OR p.barcode=NEW.barcode) AND p.id<>NEW.product_id) THEN
        RAISE unique_violation USING MESSAGE='Code reserved by another product';
    END IF;
    RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS master_alias_guard_trigger ON product_aliases;
CREATE TRIGGER master_alias_guard_trigger BEFORE INSERT OR UPDATE ON product_aliases FOR EACH ROW EXECUTE FUNCTION master_alias_guard();
COMMIT;
