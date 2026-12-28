import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { assertDeployedEnv } from "./src/config/build-env.ts";

// https://vitejs.dev/config/
export default defineConfig(({ command, mode }) => {
  assertDeployedEnv(command, loadEnv(mode, import.meta.dirname));

  return {
    resolve: {
      tsconfigPaths: true,
    },
    plugins: [
      tailwindcss(),
      tanstackRouter({
        target: "react",
        autoCodeSplitting: true,
        // The local demo uses the checked-in tree without rewriting source files.
        enableRouteGeneration: mode !== "demo",
      }),
      react(),
    ],
  };
});
