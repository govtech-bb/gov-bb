import {
  AdvancedMarker,
  APILoadingStatus,
  APIProvider,
  Map,
  type MapMouseEvent,
  useApiLoadingStatus,
} from "@vis.gl/react-google-maps";
import type { JSX } from "react";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import {
  GOOGLE_MAPS_API_KEY,
  GOOGLE_MAPS_MAP_ID,
} from "../../config/google-maps";

/** Barbados, with a small margin round the coast — the pin cannot leave it. */
const BARBADOS = { south: 13.03, west: -59.66, north: 13.34, east: -59.41 };
/** How far the map can be panned: Barbados with a 10% margin on each side. */
const VIEWPORT = {
  south: 12.999,
  west: -59.685,
  north: 13.371,
  east: -59.385,
};
const CENTRE = { lat: 13.19, lng: -59.54 };
// One arrow-key press moves the pin about 50 metres.
const NUDGE_DEGREES = 0.0005;
const NUDGE: Record<string, [number, number]> = {
  ArrowUp: [NUDGE_DEGREES, 0],
  ArrowDown: [-NUDGE_DEGREES, 0],
  ArrowLeft: [0, -NUDGE_DEGREES],
  ArrowRight: [0, NUDGE_DEGREES],
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** Keep a placed pin inside Barbados, so it always routes to a polyclinic. */
export function clampToBarbados(lat: number, lon: number): [number, number] {
  return [
    clamp(lat, BARBADOS.south, BARBADOS.north),
    clamp(lon, BARBADOS.west, BARBADOS.east),
  ];
}

declare global {
  interface Window {
    gm_authFailure?: () => void;
  }
}

// Google calls gm_authFailure once, when it refuses the key (a bad key, or a
// page the key's referrer list does not allow), and leaves a broken map
// behind. It is kept for the page, so a map opened again later fails too.
let keyRefused = false;
const keyRefusedListeners = new Set<() => void>();
window.gm_authFailure = () => {
  keyRefused = true;
  keyRefusedListeners.forEach((listener) => listener());
};
const subscribeToKeyRefused = (listener: () => void) => {
  keyRefusedListeners.add(listener);
  return () => {
    keyRefusedListeners.delete(listener);
  };
};

// Loaded with the map, so a pin that cannot load fails the map. Otherwise the
// map would show without its pin. One array: the provider compares it.
const LIBRARIES = ["marker"];

type PinMapProps = {
  /** The placed pin, or null before the applicant has moved it. */
  value: [number, number] | null;
  onChange: (lat: number, lon: number) => void;
  describedBy: string;
};

/**
 * A map of Barbados with one pin the applicant moves to where their address is
 * — by dragging it, clicking or tapping the map, or focusing the pin and using
 * the arrow keys. Shown only when address suggestions are unavailable or find
 * nothing, so the applicant can still give us a location to route their
 * application by.
 */
export default function LocationPinMap(props: PinMapProps): JSX.Element {
  // Thrown during render so MapLoadBoundary shows its fallback instead.
  if (useSyncExternalStore(subscribeToKeyRefused, () => keyRefused)) {
    throw new Error("Google Maps refused the key");
  }

  return (
    <APIProvider apiKey={GOOGLE_MAPS_API_KEY} libraries={LIBRARIES}>
      <PinMap {...props} />
    </APIProvider>
  );
}

function PinMap({ value, onChange, describedBy }: PinMapProps): JSX.Element {
  const status = useApiLoadingStatus();
  const marker = useRef<google.maps.marker.AdvancedMarkerElement>(null);
  // The same object until the pin moves: the marker writes its position again
  // whenever this changes, which would pull back a pin being dragged.
  const position = useMemo(
    () => (value ? { lat: value[0], lng: value[1] } : CENTRE),
    [value],
  );

  const place = (lat: number, lon: number) => {
    const [clampedLat, clampedLon] = clampToBarbados(lat, lon);
    // A drag leaves the pin where it was dropped; put it back on the island
    // even when the clamped point is the one it already had.
    if (marker.current) {
      marker.current.position = { lat: clampedLat, lng: clampedLon };
    }
    onChange(clampedLat, clampedLon);
  };

  // Google draws the pin's element after this component renders, so it is made
  // keyboard-operable once it exists.
  const makeKeyboardOperable = useCallback(
    (element: google.maps.marker.AdvancedMarkerElement | null) => {
      marker.current = element;
      if (!element) return;
      element.setAttribute("role", "button");
      element.setAttribute(
        "aria-label",
        "Map pin for your address. Use the arrow keys to move it.",
      );
      element.setAttribute("aria-describedby", describedBy);
    },
    [describedBy],
  );
  // Google has its own keyboard drag (Alt + Enter, then the arrows). While it
  // runs, the arrows are Google's, and the pin is placed when the drag ends.
  // Where the drag started, while one runs.
  const dragStart = useRef<[number, number] | null>(null);
  const nudge = (keyEvent: KeyboardEvent) => {
    const step = NUDGE[keyEvent.key];
    if (!step || dragStart.current) return;
    keyEvent.preventDefault();
    keyEvent.stopPropagation();
    place(position.lat + step[0], position.lng + step[1]);
  };

  // A script that will not load fails the map here, so MapLoadBoundary shows
  // its fallback instead of an empty box.
  if (status === APILoadingStatus.FAILED) {
    throw new Error("Google Maps did not load");
  }

  return (
    <Map
      className="address-pin-map"
      clickableIcons={false}
      defaultCenter={position}
      defaultZoom={value ? 16 : 11}
      disableDefaultUI
      gestureHandling="cooperative"
      mapId={GOOGLE_MAPS_MAP_ID}
      minZoom={10}
      onClick={(event: MapMouseEvent) => {
        const point = event.detail.latLng;
        // Before the pin is drawn, the applicant could not see what they placed.
        if (point && marker.current) place(point.lat, point.lng);
      }}
      // The vector map draws its place and road names with WebAssembly, which
      // our CSP blocks. The raster map shows them without it.
      renderingType="RASTER"
      restriction={{ latLngBounds: VIEWPORT }}
      zoomControl
    >
      <AdvancedMarker
        draggable
        onDragEnd={(event) => {
          const start = dragStart.current;
          dragStart.current = null;
          if (!event.latLng) return;
          const [lat, lon] = [event.latLng.lat(), event.latLng.lng()];
          // A drag cancelled with Escape ends where it started. Before a pin
          // is placed, that is the centre of the island: not an address.
          if (start && start[0] === lat && start[1] === lon) return;
          place(lat, lon);
        }}
        onDragStart={(event) => {
          dragStart.current = event.latLng
            ? [event.latLng.lat(), event.latLng.lng()]
            : [position.lat, position.lng];
        }}
        onKeyDown={nudge}
        position={position}
        ref={makeKeyboardOperable}
      >
        <span className="address-pin" />
      </AdvancedMarker>
    </Map>
  );
}
