// ZCode's portable JavaScript release checks whether it is embedded in a
// Node single-executable application. Bun 1.4.5 doesn't expose node:sea.
// Only preload this for ZCode and its app-server process.
Bun.plugin({
  name: "zcode-portable",
  setup(build) {
    build.onResolve({ namespace: "node", filter: /^sea$/ }, () => ({ namespace: "zcode", path: "sea" }));
    build.onLoad({ namespace: "zcode", filter: /^sea$/ }, () => ({
      loader: "object", exports: { isSea: () => false },
    }));
  },
});
