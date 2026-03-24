/**
 * Standalone script: upload oa-assistant-1.2.1.zip to WordPress via wp-admin
 * Usage: node upload-plugin.js
 */

const puppeteer = require('puppeteer');
const path = require('path');
const Store = require('electron-store');

// Same store config as main.js
const store = new Store({
  encryptionKey: 'oa-dashboard-v1-enc-key',
  name: 'oa-data',
});

const ZIP_PATH = path.resolve('C:\\Users\\odear\\oa-plugin\\oa-assistant-1.2.1.zip');
const TARGET_URL = 'https://olivier.webarctic.nl';

async function findSiteCredentials() {
  const users = store.get('users', {});
  for (const user of Object.values(users)) {
    for (const site of (user.sites || [])) {
      const siteUrl = (site.url || site.siteUrl || '').replace(/\/$/, '');
      if (siteUrl.includes('olivier.webarctic.nl') || siteUrl.includes('webarctic')) {
        console.log(`Found site for user ${user.username}:`, JSON.stringify(site, null, 2));
        return site;
      }
    }
  }
  return null;
}

async function main() {
  const site = await findSiteCredentials();
  if (!site) {
    console.error('No site credentials found for olivier.webarctic.nl in the store.');
    console.log('All users/sites:');
    const users = store.get('users', {});
    for (const [u, data] of Object.entries(users)) {
      console.log(`  ${u}: ${(data.sites || []).map(s => s.url || s.siteUrl).join(', ')}`);
    }
    process.exit(1);
  }

  const wpUser = site.wpUsername || site.adminUsername || site.username;
  const wpPass = site.wpPassword || site.adminPassword || site.password;
  const loginUrl = `${TARGET_URL}/wp-login.php`;

  if (!wpUser || !wpPass) {
    console.error('No WP username/password found in site object:', site);
    process.exit(1);
  }

  console.log(`Logging in as: ${wpUser}`);

  const browser = await puppeteer.launch({
    executablePath: puppeteer.executablePath(),
    headless: false, // toon browser zodat je kunt meekijken
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 900 });

  // Step 1: Login
  console.log('Navigating to login...');
  await page.goto(loginUrl, { waitUntil: 'networkidle2', timeout: 30000 });
  await page.type('#user_login', wpUser, { delay: 50 });
  await page.type('#user_pass', wpPass, { delay: 50 });
  await page.click('#wp-submit');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 });

  if (page.url().includes('wp-login.php')) {
    console.error('Login failed — still on login page. Check credentials.');
    await browser.close();
    process.exit(1);
  }
  console.log('Logged in, current URL:', page.url());

  // Step 2: Go to plugin upload page
  const uploadUrl = `${TARGET_URL}/wp-admin/plugin-install.php`;
  console.log('Navigating to plugin-install.php...');
  await page.goto(uploadUrl, { waitUntil: 'networkidle2', timeout: 30000 });

  // Step 3: Click "Upload Plugin" button
  await page.waitForSelector('a.upload-view-toggle', { timeout: 10000 });
  await page.click('a.upload-view-toggle');
  await page.waitForSelector('#pluginzip', { timeout: 10000 });

  // Step 4: Select the zip file
  console.log('Setting file input to:', ZIP_PATH);
  const fileInput = await page.$('#pluginzip');
  await fileInput.uploadFile(ZIP_PATH);

  // Step 5: Submit
  await page.click('#install-plugin-submit');
  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 60000 });

  const content = await page.content();
  console.log('Page URL after upload:', page.url());

  if (content.includes('replace current') || content.includes('Replace current')) {
    // WordPress asks to replace — click the replace button
    console.log('WordPress asks to replace — clicking Replace...');
    const replaceBtn = await page.$('a.update-from-upload-overwrite');
    if (replaceBtn) {
      await replaceBtn.click();
      await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 });
    }
  }

  const finalContent = await page.content();
  console.log('Final page URL:', page.url());

  if (finalContent.includes('Plugin updated successfully') || finalContent.includes('Successfully installed') || finalContent.includes('Plugin installed successfully')) {
    console.log('✅ Plugin uploaded and installed successfully!');
  } else if (finalContent.includes('Activate Plugin') || finalContent.includes('activate')) {
    console.log('✅ Plugin installed — may need activation (was already active, should be fine).');
  } else {
    // Print relevant section of page for debugging
    const bodyText = await page.evaluate(() => document.body.innerText.substring(0, 2000));
    console.log('⚠️  Unclear result. Page content:\n', bodyText);
  }

  await browser.close();
}

main().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
