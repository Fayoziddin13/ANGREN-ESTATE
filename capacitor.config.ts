import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "uz.angrenestate.app",
  appName: "ANGREN ESTATE",
  webDir: "public",
  server: {
    url: "https://angrenestate.uz",
    cleartext: false,
    androidScheme: "https",
    allowNavigation: [
      "https://angrenestate.uz",
      "https://*.angrenestate.uz",
      "https://api-maps.yandex.ru",
      "https://*.yandex.ru",
      "https://*.yastatic.net",
      "https://*.tile.openstreetmap.org",
      "https://*.arcgisonline.com",
      "https://*.supabase.co",
      "https://t.me",
      "https://*.t.me",
    ],
  },
  android: {
    allowMixedContent: false,
    captureInput: true,
    webContentsDebuggingEnabled: false,
    backgroundColor: "#167d4f",
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 2000,
      launchAutoHide: true,
      backgroundColor: "#167d4f",
      androidSplashResourceName: "splash",
      androidScaleType: "CENTER_CROP",
      showSpinner: false,
    },
    StatusBar: {
      style: "DARK",
      backgroundColor: "#167d4f",
    },
  },
};

export default config;
