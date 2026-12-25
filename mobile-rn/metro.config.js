const fs = require("node:fs");
const path = require("node:path");
const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, "..");
const clientCoreRoot = path.resolve(repoRoot, "packages", "client-core");
const uiRoot = path.resolve(repoRoot, "src", "ui");
const clientCoreSrcRoot = path.resolve(clientCoreRoot, "src");

const defaultConfig = getDefaultConfig(projectRoot);
const upstreamResolveRequest = defaultConfig.resolver.resolveRequest;

/**
 * Custom resolver enabling direct TypeScript source imports from @localmcp/client-core/src
 * (which uses TypeScript NodeNext `.js` extensions in relative imports) and clean resolution
 * of the shared zero-dependency `src/ui/copy.js` dictionary without needing prebuilt dist/.
 */
function resolveRequest(context, moduleName, platform) {
  if (moduleName.startsWith("@localmcp/client-core")) {
    const subpath = moduleName.slice("@localmcp/client-core".length);
    const subpathMap = {
      "": "index.ts",
      "/i18n": "i18n/runtime.ts",
      "/theme": "theme/tokens.ts",
      "/migration": "migration/device-store-migration.ts",
      "/home-list": "orchestration/home-list.ts",
      "/chat-chrome": "contracts/chat-chrome.ts",
      "/transport": "runtime/transport.ts",
    };
    const relTarget = subpathMap[subpath];
    if (relTarget) {
      return {
        type: "sourceFile",
        filePath: path.join(clientCoreSrcRoot, relTarget),
      };
    }
  }

  if (
    moduleName.startsWith(".") &&
    moduleName.endsWith(".js") &&
    context.originModulePath &&
    path.resolve(context.originModulePath).startsWith(clientCoreSrcRoot)
  ) {
    const baseDir = path.dirname(context.originModulePath);
    const jsPath = path.resolve(baseDir, moduleName);
    if (!fs.existsSync(jsPath)) {
      const tsPath = jsPath.slice(0, -3) + ".ts";
      if (fs.existsSync(tsPath)) {
        return { type: "sourceFile", filePath: tsPath };
      }
      const tsxPath = jsPath.slice(0, -3) + ".tsx";
      if (fs.existsSync(tsxPath)) {
        return { type: "sourceFile", filePath: tsxPath };
      }
    }
  }

  if (upstreamResolveRequest) {
    return upstreamResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
}

const config = {
  watchFolders: [clientCoreRoot, uiRoot],
  resolver: {
    nodeModulesPaths: [path.resolve(projectRoot, "node_modules")],
    unstable_enableSymlinks: true,
    unstable_enablePackageExports: true,
    resolveRequest,
  },
};

module.exports = mergeConfig(defaultConfig, config);
