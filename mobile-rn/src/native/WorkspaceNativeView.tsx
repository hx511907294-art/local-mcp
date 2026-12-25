import { requireNativeComponent, type ViewProps } from "react-native";

export interface WorkspaceNativeViewProps extends ViewProps {
  readonly active?: boolean;
}

export const WorkspaceNativeView = requireNativeComponent<WorkspaceNativeViewProps>(
  "LmcpWorkspaceNativeView"
);
