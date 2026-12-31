import { Component, type ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import LocationPinMap, { clampToBarbados } from "./location-pin-map";

// jsdom cannot draw a Google map, so the Maps SDK is faked at its edge. The
// map behaviour is tested through the address field
// (address-lookup-field.spec.tsx). This file holds what has to start from a
// fresh page: Google refuses a key once per page.
vi.mock("@vis.gl/react-google-maps", () => ({
  APILoadingStatus: { LOADED: "LOADED", FAILED: "FAILED" },
  APIProvider: ({ children }: { children: ReactNode }) => children,
  useApiLoadingStatus: () => "LOADED",
  Map: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AdvancedMarker: ({ ref }: { ref: (element: HTMLElement | null) => void }) => (
    <div ref={ref} tabIndex={0} />
  ),
}));

// Stands in for the field's MapLoadBoundary.
class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  render(): ReactNode {
    return this.state.failed ? "The map failed" : this.props.children;
  }
}

const renderMap = () =>
  render(
    <Boundary>
      <LocationPinMap value={null} onChange={() => {}} describedBy="hint" />
    </Boundary>,
  );

it("fails once Google refuses the key, and again when the map is opened later", () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const { unmount } = renderMap();
    expect(
      screen.getByRole("button", { name: /^Map pin for your address/ }),
    ).toBeTruthy();

    act(() => window.gm_authFailure?.());
    expect(screen.getByText("The map failed")).toBeTruthy();

    // Google does not call gm_authFailure again on the same page.
    unmount();
    renderMap();
    expect(screen.getByText("The map failed")).toBeTruthy();
  } finally {
    consoleError.mockRestore();
  }
});

describe("clampToBarbados", () => {
  it("leaves a point on the island alone", () => {
    expect(clampToBarbados(13.1, -59.6)).toEqual([13.1, -59.6]);
  });

  it.each([
    [14, -59.6, [13.34, -59.6]],
    [12, -59.6, [13.03, -59.6]],
    [13.1, -60, [13.1, -59.66]],
    [13.1, -59, [13.1, -59.41]],
  ])("moves %s, %s to the nearest edge", (lat, lon, expected) => {
    expect(clampToBarbados(lat, lon)).toEqual(expected);
  });
});
