import { expect, test } from "vitest";
import { createEditorApi } from "../api/client";
import { liveUrl, reviewLink } from "./review-link";

const api = createEditorApi("https://api.example.test", "https://site.example.test/ignored/path");

test("a review link is the live page on the site, with the token encoded", () => {
  expect(reviewLink(api, "/money/severance-pay", "token with spaces&=/?#")).toBe(
    "https://site.example.test/money/severance-pay?preview=token%20with%20spaces%26%3D%2F%3F%23",
  );
});

test.each([
  ["no token", api, undefined],
  ["an empty token", api, ""],
  ["no site address", createEditorApi("https://api.example.test"), "review-token"],
])("there is no review link with %s", (_name, editorApi, token) => {
  expect(reviewLink(editorApi, "/money/severance-pay", token)).toBeFalsy();
});

const fields = { url: "/money/severance-pay" };

test("a change that keeps the page's address is reviewed at it", () => {
  expect(
    liveUrl({
      fields,
      changes: [{ field: "title", live: "Old", proposed: "New" }],
    }),
  ).toBe("/money/severance-pay");
});

test("a change that moves the page is reviewed at its live address", () => {
  expect(
    liveUrl({
      fields,
      changes: [
        {
          field: "url",
          live: "/money/calculate-severance-pay",
          proposed: fields.url,
        },
      ],
    }),
  ).toBe("/money/calculate-severance-pay");
});
