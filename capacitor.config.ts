import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.colormesomething.app',
  appName: 'Color Me Something',
  webDir: 'dist-app',
  ios: {
    contentInset: 'never',
    backgroundColor: '#F5F3EE',
    allowsLinkPreview: false,
    preferredContentMode: 'mobile',
  },
  android: {
    backgroundColor: '#F5F3EE',
    allowMixedContent: false,
    captureInput: true,
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      launchShowDuration: 350,
      backgroundColor: '#F6F4EE',
      showSpinner: false,
    },
    StatusBar: {
      style: 'LIGHT',
      backgroundColor: '#F5F3EE',
    },
  },
};

export default config;
