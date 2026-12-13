// The Android and iOS apps load the live web app, so the server stays the one place the app is built and updated.
// Set the address before syncing: APP_PUBLIC_URL=https://… npx cap sync
// APP_ID is the store id of the app (com.….…). Pick it once: the stores never let it change.
const url = process.env.APP_PUBLIC_URL || 'https://explainer-studio.invalid';

module.exports = {
  appId: process.env.APP_ID || 'com.explainerstudio.app',
  appName: 'Explainer Studio',
  webDir: 'www',
  server: { url, errorPath: 'offline.html' },
  plugins: {
    SocialLogin: { providers: { google: true, apple: true, facebook: false, twitter: false } },
  },
};
