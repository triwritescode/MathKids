// Learn more https://docs.expo.dev/guides/customizing-metro
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Server-only secrets (service-role key, DB URL) for scripts/seed-questions.mjs.
// Metro must never see this file: it isn't app code, and a bundler error on it
// prints the file's contents (the secrets) in the terminal and the device LogBox.
config.resolver.blockList = [].concat(config.resolver.blockList ?? [], /(^|[\\/])\.env\.seed\.local$/);

module.exports = config;
