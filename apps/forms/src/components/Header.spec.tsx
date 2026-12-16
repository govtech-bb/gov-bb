import { render, screen, within } from "@testing-library/react";
import { CHAT_URL } from "../config/chat";
import { LANDING_URL } from "../config/landing";
import { TRACKER_URL } from "../config/tracker";
import Header from "./Header";

describe("Header", () => {
  function primaryNavLinks() {
    render(<Header />);
    return within(
      screen.getByRole("navigation", { name: "Primary navigation" }),
    ).getAllByRole("link");
  }

  it("shows landing's primary nav, in landing's order, without About Barbados", () => {
    expect(primaryNavLinks().map((link) => link.textContent)).toEqual([
      "Services",
      "Track my application",
      "Ask Assistant",
    ]);
  });

  it("links each item to the same host landing does", () => {
    expect(primaryNavLinks().map((link) => link.getAttribute("href"))).toEqual([
      `${LANDING_URL}/services`,
      TRACKER_URL,
      CHAT_URL,
    ]);
  });

  it("keeps every nav link in the same tab", () => {
    for (const link of primaryNavLinks()) {
      expect(link).not.toHaveAttribute("target");
    }
  });
});
