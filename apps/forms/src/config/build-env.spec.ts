import { assertDeployedEnv } from "./build-env";

const allSet = {
  VITE_API_URL: "https://api.example",
  VITE_LANDING_URL: "https://landing.example",
  VITE_CHAT_URL: "https://chat.example",
  VITE_GOOGLE_MAPS_API_KEY: "browser-key",
  VITE_GOOGLE_MAPS_MAP_ID: "map-id",
};

describe("assertDeployedEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("on an Amplify build", () => {
    beforeEach(() => {
      vi.stubEnv("AWS_APP_ID", "dexample");
      vi.stubEnv("AWS_BRANCH", "staging");
    });

    it("passes when every required variable is set", () => {
      expect(() => assertDeployedEnv("build", allSet)).not.toThrow();
    });

    it.each(Object.keys(allSet))(
      "fails when %s is missing or blank",
      (name) => {
        for (const value of [undefined, "", "   "]) {
          expect(() =>
            assertDeployedEnv("build", { ...allSet, [name]: value }),
          ).toThrow(
            `[forms] ${name} must be set on the Amplify branch (staging)`,
          );
        }
      },
    );

    it("names every missing variable", () => {
      expect(() => assertDeployedEnv("build", {})).toThrow(
        "VITE_API_URL, VITE_LANDING_URL, VITE_CHAT_URL, VITE_GOOGLE_MAPS_API_KEY, VITE_GOOGLE_MAPS_MAP_ID",
      );
    });

    it("ignores the dev server", () => {
      expect(() => assertDeployedEnv("serve", {})).not.toThrow();
    });
  });

  it("lets a local or CI build through with nothing set", () => {
    vi.stubEnv("AWS_APP_ID", undefined);
    expect(() => assertDeployedEnv("build", {})).not.toThrow();
  });
});
