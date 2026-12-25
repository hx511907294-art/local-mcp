import { requireNativeComponent, type ViewProps } from "react-native";

export interface VideoNativeViewProps extends ViewProps {
  readonly sourceUri: string;
  readonly trustedOrigin: string;
  readonly bearerToken?: string;
  readonly peerToken?: string;
  readonly deviceId?: string;
  readonly paused?: boolean;
  readonly muted?: boolean;
}

export const VideoNativeView = requireNativeComponent<VideoNativeViewProps>("LmcpVideoNativeView");
