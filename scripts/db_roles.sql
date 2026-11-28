\set ON_ERROR_STOP on
SELECT format('CREATE ROLE %I LOGIN', :'app_user')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT NOBYPASSRLS',
  :'app_user', :'app_password'
) \gexec
BEGIN;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA public FROM :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM :"app_user";
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM :"app_user";
GRANT SELECT, INSERT ON TABLE
  users, warehouses, user_warehouses, zones, bins, suppliers, customers,
  products, lots, stock_guards, stock_movements, orders, order_lines,
  reservations, stock_blocks, receipts, receipt_lines, transfers, pick_tasks,
  shipments, return_lines, inventory_counts, inventory_lines, audit_events,
  idempotency_records, outbox_events, rate_limit_counters, master_entries, product_aliases TO :"app_user";
-- stock_guards requires UPDATE privilege for SELECT FOR UPDATE, not data updates.
GRANT UPDATE ON TABLE users, products, lots, stock_guards, orders, reservations,
  master_entries, product_aliases, suppliers, customers, zones, bins,
  stock_blocks, receipts, receipt_lines, transfers, pick_tasks, shipments,
  inventory_counts, inventory_lines, outbox_events, rate_limit_counters TO :"app_user";
GRANT DELETE ON TABLE user_warehouses, rate_limit_counters TO :"app_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_user";
COMMIT;
