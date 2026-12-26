import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo-modules-core";

// Android's built-in notification reader for automatic transactions
// (android/…/PaymentListenerService.kt). Missing on the web, iOS and in Expo
// Go: then `available` is false and the app offers the Shortcut / MacroDroid
// setup instead.
type Native = {
  isEnabled(): boolean;
  openSettings(): void;
  setAddress(url: string | null): void;
};

const native = Platform.OS === "android" ? requireOptionalNativeModule<Native>("PaymentListener") : null;

export const paymentListener = {
  available: native !== null,
  isEnabled: () => native?.isEnabled() ?? false,
  openSettings: () => native?.openSettings(),
  setAddress: (url: string | null) => native?.setAddress(url),
};
