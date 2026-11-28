import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);
const solidPackageRoot = dirname(require.resolve("@opentui/solid"));
const corePackageRoot = dirname(require.resolve("@opentui/core"));
const solidRuntimeRoot = dirname(dirname(require.resolve("solid-js")));
const solidClientPath = join(solidRuntimeRoot, "dist/solid.js");
const solidStorePath = join(solidRuntimeRoot, "store/dist/store.js");
const solidTransformPath = join(solidPackageRoot, "scripts/solid-transform.js");
const bunVersion = (process.versions as NodeJS.ProcessVersions & { readonly bun?: string }).bun;
const usingBun = typeof bunVersion === "string";

interface SolidTransformModule {
  transformSolidSource: (
    code: string,
    options: {
      readonly filename: string;
      readonly moduleName: string;
      readonly resolvePath: (specifier: string) => string | null;
    },
  ) => Promise<string>;
}

export default defineConfig(async () => {
  const { transformSolidSource } = (await import(
    pathToFileURL(solidTransformPath).href
  )) as SolidTransformModule;

  const aliases = [
    { find: /^solid-js$/, replacement: solidClientPath },
    { find: /^solid-js\/store$/, replacement: solidStorePath },
    ...(usingBun
      ? [
          { find: /^@opentui\/core$/, replacement: join(corePackageRoot, "index.bun.js") },
          { find: /^@opentui\/core\/testing$/, replacement: join(corePackageRoot, "testing.bun.js") },
          { find: /^@opentui\/solid$/, replacement: join(solidPackageRoot, "index.bun.js") },
        ]
      : []),
  ];

  return {
    plugins: [
      {
        name: "opentui-solid-jsx",
        enforce: "pre",
        async transform(code: string, id: string) {
          if (!/\.[cm]?[jt]sx(?:[?#].*)?$/.test(id)) {
            return null;
          }

          return {
            code: await transformSolidSource(code, {
              filename: id,
              moduleName: "@opentui/solid",
              resolvePath: (specifier) => {
                if (specifier === "solid-js") {
                  return solidClientPath;
                }
                if (specifier === "solid-js/store") {
                  return solidStorePath;
                }

                return null;
              },
            }),
            map: null,
          };
        },
      },
    ],
    resolve: {
      alias: aliases,
    },
    ssr: {
      noExternal: ["@opentui/core", "@opentui/solid"],
    },
    test: {
      include: ["src/**/*.test.{ts,tsx}"],
    },
  };
});
