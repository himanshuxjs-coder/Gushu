/**
 * Collects successive high-accuracy fixes instead of accepting the first
 * network-assisted estimate. Stops early at 25m; after 45s it accepts only
 * a fix within 100m. A worse fix is never saved over the last known location.
 */
export function getAccuratePosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("This device does not provide geolocation."));
      return;
    }

    let best: GeolocationPosition | null = null;
    let settled = false;
    let watchId: number | null = null;

    const finish = (position?: GeolocationPosition, error?: GeolocationPositionError | Error) => {
      if (settled) return;
      settled = true;
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      window.clearTimeout(timer);
      if (error) reject(error);
      else if (position) resolve(position);
    };

    const timer = window.setTimeout(() => {
      if (best && best.coords.accuracy <= 100) finish(best);
      else finish(undefined, new Error(
        best
          ? `Location accuracy is currently ±${Math.round(best.coords.accuracy)}m. Move outdoors or near a window and retry; Gushu requires a fix within 100m.`
          : "The device could not obtain a GPS fix. Turn on precise Location Services and retry."
      ));
    }, 45000);

    try {
      watchId = navigator.geolocation.watchPosition(
        (position) => {
          if (!best || position.coords.accuracy < best.coords.accuracy) {
            best = position;
          }
          if (position.coords.accuracy <= 25) finish(position);
        },
        (error) => {
          if (error.code === 1) finish(undefined, error);
          // Temporary provider errors are allowed to recover until timeout.
        },
        { enableHighAccuracy: true, timeout: 50000, maximumAge: 0 }
      );
    } catch (error) {
      finish(undefined, error instanceof Error ? error : new Error("Could not start GPS."));
    }
  });
}
