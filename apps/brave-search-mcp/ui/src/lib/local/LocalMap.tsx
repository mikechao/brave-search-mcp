import type { ReactNode } from 'react';
import type { ContextPlace, LocalBusinessItem } from './types';
import { defaults as defaultControls } from 'ol/control/defaults.js';
import { boundingExtent } from 'ol/extent.js';
import { defaults as defaultInteractions } from 'ol/interaction/defaults.js';
import LayerGroup from 'ol/layer/Group.js';
import OpenLayersMap from 'ol/Map.js';
import Overlay from 'ol/Overlay.js';
import { fromLonLat } from 'ol/proj.js';
import View from 'ol/View.js';
import { apply } from 'ol-mapbox-style';
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const MAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const EMPTY_CONTEXT_PLACES: ContextPlace[] = [];

interface LocalMapProps {
  items: LocalBusinessItem[];
  selectedIndex: number | null;
  onSelectIndex: (index: number) => void;
  contextPlaces?: ContextPlace[];
}

interface PlacePin {
  key: string;
  place: ContextPlace;
  index?: number;
  inContext: boolean;
  position: number[];
}

function PlaceOverlay({
  map,
  position: [x, y],
  popup = false,
  children,
}: {
  map: OpenLayersMap;
  position: number[];
  popup?: boolean;
  children: ReactNode;
}) {
  const [element] = useState(() => document.createElement('div'));

  useEffect(() => {
    const pixel = popup ? map.getPixelFromCoordinate([x, y]) : null;
    const showBelow = pixel && pixel[1] < (map.getSize()?.[1] ?? 0) / 2;
    const overlay = new Overlay({
      element,
      position: [x, y],
      positioning: popup ? (showBelow ? 'top-center' : 'bottom-center') : 'center-center',
      offset: [0, popup ? (showBelow ? 20 : -20) : 0],
      autoPan: popup,
      // Draw the popup above marker overlays. The marker buttons receive their own clicks.
      insertFirst: !popup,
    });
    map.addOverlay(overlay);

    return () => {
      map.removeOverlay(overlay);
    };
  }, [element, map, popup, x, y]);

  return createPortal(children, element);
}

export function LocalMap({
  items,
  selectedIndex,
  onSelectIndex,
  contextPlaces = EMPTY_CONTEXT_PLACES,
}: LocalMapProps) {
  const containerRef = useRef<HTMLElement>(null);
  const [map, setMap] = useState<OpenLayersMap | null>(null);
  const [openPopupKey, setOpenPopupKey] = useState<string | null>(null);
  const [baseMapFailed, setBaseMapFailed] = useState(false);

  const placeKey = (place: ContextPlace) => `${place.name}-${place.address}`;
  const itemKeys = new Set(items.map(placeKey));
  const contextKeys = new Set(contextPlaces.map(placeKey));
  const pins: PlacePin[] = [];

  items.forEach((item, index) => {
    if (!item.coordinates) return;
    const [lat, lon] = item.coordinates;
    const key = placeKey(item);
    pins.push({
      key: `current-${item.id ?? key}-${index}`,
      place: item,
      index,
      inContext: contextKeys.has(key),
      position: fromLonLat([lon, lat]),
    });
  });

  for (const place of contextPlaces) {
    const key = placeKey(place);
    if (!place.coordinates || itemKeys.has(key)) continue;
    const [lat, lon] = place.coordinates;
    pins.push({
      key: `context-${key}`,
      place,
      inContext: true,
      position: fromLonLat([lon, lat]),
    });
  }

  const [minX, minY, maxX, maxY] = boundingExtent(pins.map(pin => pin.position));
  const hasPins = pins.length > 0;
  const popupPin = pins.find(pin => pin.key === openPopupKey);

  useEffect(() => {
    const target = containerRef.current;
    if (!target) return;

    const baseMap = new LayerGroup();
    const instance = new OpenLayersMap({
      target,
      layers: [baseMap],
      view: new View({ minZoom: 1 }),
      controls: defaultControls({ attributionOptions: { collapsible: false }, rotate: false }),
      interactions: defaultInteractions({ altShiftDragRotate: false, pinchRotate: false }),
    });
    instance.on('click', () => setOpenPopupKey(null));
    setMap(instance);

    let disposed = false;
    // Use browser fonts for map labels so the sandbox only needs the tile provider.
    void apply(baseMap, MAP_STYLE_URL, { webfonts: false }).catch(() => {
      if (!disposed) setBaseMapFailed(true);
    });

    return () => {
      disposed = true;
      instance.dispose();
    };
  }, []);

  useEffect(() => {
    if (!map || !hasPins) return;

    const fitPins = () => {
      const size = map.getSize();
      if (!size || size[0] <= 0 || size[1] <= 0) return;

      const view = map.getView();
      if (minX === maxX && minY === maxY) {
        view.setCenter([minX, minY]);
        view.setZoom(14);
      } else {
        const padding = Math.min(40, size[0] / 4, size[1] / 4);
        view.fit([minX, minY, maxX, maxY], {
          size,
          maxZoom: 15,
          padding: [padding, padding, padding, padding],
        });
      }
    };

    map.on('change:size', fitPins);
    fitPins();
    return () => map.un('change:size', fitPins);
  }, [map, hasPins, minX, minY, maxX, maxY]);

  return (
    <>
      <section
        className="local-map-container"
        ref={containerRef}
        aria-label="Map of local places"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: OpenLayers handles keyboard pan and zoom on this target.
        tabIndex={0}
      />
      {baseMapFailed && (
        <div className="local-map-status" role="status">
          Map tiles are unavailable.
        </div>
      )}
      {map &&
        pins.map(({ key, place, index, inContext, position }) => (
          <PlaceOverlay key={key} map={map} position={position}>
            <button
              type="button"
              aria-label={place.name}
              aria-expanded={openPopupKey === key}
              className={[
                'local-map-marker',
                index === selectedIndex ? 'local-map-marker--selected' : '',
                index === undefined ? 'local-map-marker--context-only' : '',
                index !== undefined && inContext ? 'local-map-marker--context' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              onPointerDown={event => event.stopPropagation()}
              onClick={() => {
                if (index !== undefined) onSelectIndex(index);
                setOpenPopupKey(key);
              }}
            >
              <span className="local-map-marker-inner">
                {index === undefined ? '✓' : index + 1}
              </span>
            </button>
          </PlaceOverlay>
        ))}
      {map && popupPin && (
        <PlaceOverlay map={map} position={popupPin.position} popup>
          <div className="local-map-popup">
            <strong>{popupPin.place.name}</strong>
            {popupPin.place.rating && <div>★{popupPin.place.rating.toFixed(1)}</div>}
            <div>{popupPin.place.address}</div>
            {popupPin.inContext && <div className="local-map-popup-context">✓ In context</div>}
          </div>
        </PlaceOverlay>
      )}
    </>
  );
}
