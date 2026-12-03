/**
 * Puppeteer's bundled Chrome download often fails on Windows
 * (cache folder exists but chrome.exe is missing). Skip it and
 * use the machine's installed Chrome via WhatsApp service config.
 * @type {import('puppeteer').Configuration}
 */
module.exports = {
  skipDownload: true,
};
