import { requireNativeComponent, type NativeSyntheticEvent, type ViewProps } from "react-native";

export interface VideoErrorEvent {
  readonly code?: string;
  readonly message?: string;
}

export interface VideoNativeViewProps extends ViewProps {
  readonly sourceUri: string;
  readonly trustedOrigin: string;
  readonly bearerToken?: string;
  readonly peerToken?: string;
  readonly deviceId?: string;
  readonly paused?: boolean;
  readonly muted?: boolean;
  readonly playbackRate?: number;
  readonly reloadSeq?: number;
  readonly onVideoError?: (event: NativeSyntheticEvent<VideoErrorEvent>) => void;
}

export const VideoNativeView = requireNativeComponent<VideoNativeViewProps>("LmcpVideoNativeView");
