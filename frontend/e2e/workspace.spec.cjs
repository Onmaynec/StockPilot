const {test,expect}=require('@playwright/test');

async function login(page,role){
  await page.goto('/');
  await page.getByRole('textbox',{name:'Электронная почта'}).fill(role+'@stockpilot.local');
  await page.locator('input[type=password]').fill(process.env.DEMO_PASSWORD||'DemoStock2026!');
  await page.getByRole('button',{name:'Войти',exact:true}).click();
  await expect(page.getByText('Открытые заказы')).toBeVisible();
}
async function go(page,label){
  if(page.viewportSize().width<=850)await page.getByRole('button',{name:'Открыть меню'}).click();
  await page.locator('.side-nav').getByRole('button',{name:label,exact:true}).click();
  await expect(page.locator('.page-title h1')).toHaveText(label);
}
test('workspace themes, global search, drawer, preferences and account isolation',async({page},info)=>{
  test.setTimeout(90000);
  const errors=[];page.on('pageerror',err=>errors.push(err.message));
  await login(page,'admin');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:info.outputPath('workspace-dark.png')});
  await page.getByRole('button',{name:'Светлая тема'}).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await page.reload();
  await expect(page.getByText('Открытые заказы')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme','light');
  await page.screenshot({path:info.outputPath('workspace-light.png')});
  await page.keyboard.press('Control+k');
  const search=page.getByRole('textbox',{name:'Поиск по разделам и документам'});
  await expect(search).toBeFocused();
  await search.fill('SKU-00001');
  await page.getByRole('dialog').getByRole('button',{name:/SKU-00001/}).first().click();
  const drawer=page.getByTestId('document-drawer');
  await expect(drawer).toContainText('SKU-00001');
  await page.screenshot({path:info.outputPath('workspace-drawer.png')});
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(page.locator('.recent-panel')).toContainText('SKU-00001');
  await page.getByRole('button',{name:'Центр уведомлений'}).click();
  await expect(page.getByRole('dialog')).toContainText('Состояние операций');
  await page.keyboard.press('Escape');
  await go(page,'Номенклатура');
  const filter=page.getByPlaceholder('Поиск по SKU или названию');
  await filter.fill('SKU-00001');await filter.press('Enter');
  await expect(page.locator('.configurable-table tbody tr')).toHaveCount(1);
  await page.getByRole('button',{name:'Настроить таблицу'}).click();
  await page.getByTestId('table-settings').getByLabel('Категория',{exact:true}).uncheck();
  await page.getByLabel('Плотность',{exact:true}).selectOption('compact');
  await expect(page.locator('.configurable-table')).toHaveClass(/compact/);
  await expect(page.getByRole('columnheader',{name:'Категория'})).toHaveCount(0);
  await go(page,'Обзор');await go(page,'Номенклатура');
  await expect(filter).toHaveValue('SKU-00001');
  await page.reload();
  await expect(filter).toHaveValue('SKU-00001');
  await expect(page.locator('.configurable-table')).toHaveClass(/compact/);
  await expect(page.locator('.configurable-table tbody tr')).toHaveCount(1);
  await page.locator('button[title="Выйти"]').click();
  await login(page,'picker');
  await expect(page.locator('.recent-panel')).toHaveCount(0);
  await expect(page.locator('.side-nav').getByRole('button',{name:'Администрирование',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Мои задания'}).click();
  await expect(page.getByRole('combobox',{name:'Показывать задания'})).toHaveValue('mine');
  expect(errors).toEqual([]);
});
