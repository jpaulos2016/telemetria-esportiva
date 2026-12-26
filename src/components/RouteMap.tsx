import { useEffect, useRef, useState } from "react";
import {
  AdvancedMarker,
  APIProvider,
  Map as GoogleMap,
  useMap,
} from "@vis.gl/react-google-maps";
import L from "leaflet";

type MapTypeOption = "roadmap" | "terrain" | "hybrid";

interface RouteMapProps {
  coordinates: [number, number][];
  comparisonCoordinates?: [number, number][] | null;
  showComparisonOverlay: boolean;
  defaultCenter: { lat: number; lng: number };
  quotaExceeded: boolean;
}

const GMAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "").trim();

interface GmLatLng {
  lat: number;
  lng: number;
}

interface GmPolyline {
  setMap: (map: unknown | null) => void;
}

interface GmBounds {
  extend: (pt: GmLatLng) => void;
}

interface GmNamespace {
  maps?: {
    Polyline: new (opts: Record<string, unknown>) => GmPolyline;
    LatLngBounds: new () => GmBounds;
  };
}

function getGoogleMaps(): GmNamespace["maps"] | undefined {
  return (window as unknown as { google?: GmNamespace }).google?.maps;
}

function GoogleRouteOverlays({
  coordinates,
  comparisonCoordinates,
  showComparisonOverlay,
  mapTypeId,
  defaultCenter,
}: {
  coordinates: [number, number][];
  comparisonCoordinates?: [number, number][] | null;
  showComparisonOverlay: boolean;
  mapTypeId: MapTypeOption;
  defaultCenter: { lat: number; lng: number };
}) {
  const map = useMap();
  const mainPolyRef = useRef<GmPolyline | null>(null);
  const compPolyRef = useRef<GmPolyline | null>(null);

  const coordSignature =
    coordinates.length > 0
      ? `${coordinates.length}:${coordinates[0][0]},${coordinates[0][1]}:${coordinates[coordinates.length - 1][0]},${coordinates[coordinates.length - 1][1]}`
      : "empty";

  const compSignature =
    showComparisonOverlay && comparisonCoordinates && comparisonCoordinates.length > 0
      ? `${comparisonCoordinates.length}:${comparisonCoordinates[0][0]},${comparisonCoordinates[0][1]}`
      : "none";

  useEffect(() => {
    if (!map) return;
    map.setMapTypeId(mapTypeId);
  }, [map, mapTypeId]);

  useEffect(() => {
    const gmaps = getGoogleMaps();
    if (!map || !gmaps) return;

    if (mainPolyRef.current) {
      mainPolyRef.current.setMap(null);
      mainPolyRef.current = null;
    }

    if (coordinates.length === 0) {
      map.setCenter(defaultCenter);
      map.setZoom(12);
      return;
    }

    const path = coordinates.map(([lat, lng]) => ({ lat, lng }));
    mainPolyRef.current = new gmaps.Polyline({
      path,
      geodesic: true,
      strokeColor: "#10b981",
      strokeOpacity: 0.96,
      strokeWeight: 4,
      map,
    });

    const bounds = new gmaps.LatLngBounds();
    path.forEach((pt) => bounds.extend(pt));
    if (showComparisonOverlay && comparisonCoordinates && comparisonCoordinates.length > 0) {
      comparisonCoordinates.forEach(([lat, lng]) => bounds.extend({ lat, lng }));
    }
    map.fitBounds(bounds as unknown as Parameters<typeof map.fitBounds>[0], {
      top: 40,
      right: 40,
      bottom: 40,
      left: 40,
    });

    return () => {
      if (mainPolyRef.current) {
        mainPolyRef.current.setMap(null);
        mainPolyRef.current = null;
      }
    };
    // Primitive signature dependencies prevent redundant SDK redraws
  }, [map, coordSignature, compSignature, defaultCenter.lat, defaultCenter.lng]);

  useEffect(() => {
    const gmaps = getGoogleMaps();
    if (!map || !gmaps) return;

    if (compPolyRef.current) {
      compPolyRef.current.setMap(null);
      compPolyRef.current = null;
    }

    if (!showComparisonOverlay || !comparisonCoordinates || comparisonCoordinates.length === 0) {
      return;
    }

    const compPath = comparisonCoordinates.map(([lat, lng]) => ({ lat, lng }));
    compPolyRef.current = new gmaps.Polyline({
      path: compPath,
      geodesic: true,
      strokeColor: "#f59e0b",
      strokeOpacity: 0.72,
      strokeWeight: 3,
      icons: [
        {
          icon: {
            path: "M 0,-1 0,1",
            strokeOpacity: 0.85,
            scale: 2.5,
          },
          offset: "0",
          repeat: "12px",
        },
      ],
      map,
    });

    return () => {
      if (compPolyRef.current) {
        compPolyRef.current.setMap(null);
        compPolyRef.current = null;
      }
    };
  }, [map, compSignature]);

  if (coordinates.length === 0) return null;
  const start = coordinates[0];
  const end = coordinates[coordinates.length - 1];

  return (
    <>
      <AdvancedMarker position={{ lat: start[0], lng: start[1] }} title="Início da rota">
        <div className="flex items-center justify-center rounded-md border border-emerald-200 bg-emerald-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950 shadow-md">
          A
        </div>
      </AdvancedMarker>
      <AdvancedMarker position={{ lat: end[0], lng: end[1] }} title="Fim da rota">
        <div className="flex items-center justify-center rounded-md border border-amber-200 bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-bold text-slate-950 shadow-md">
          B
        </div>
      </AdvancedMarker>
    </>
  );
}

function LeafletFallbackMap({
  coordinates,
  comparisonCoordinates,
  showComparisonOverlay,
  defaultCenter,
}: {
  coordinates: [number, number][];
  comparisonCoordinates?: [number, number][] | null;
  showComparisonOverlay: boolean;
  defaultCenter: { lat: number; lng: number };
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [defaultCenter.lat, defaultCenter.lng],
      zoom: 12,
      zoomControl: true,
    });
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 19,
    }).addTo(map);
    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [defaultCenter.lat, defaultCenter.lng]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();
    if (coordinates.length === 0) {
      map.setView([defaultCenter.lat, defaultCenter.lng], 12);
      return;
    }

    if (showComparisonOverlay && comparisonCoordinates && comparisonCoordinates.length > 0) {
      L.polyline(comparisonCoordinates, {
        color: "#f59e0b",
        weight: 3,
        opacity: 0.78,
        dashArray: "6 6",
      }).addTo(group);
    }

    const line = L.polyline(coordinates, {
      color: "#10b981",
      weight: 4,
      opacity: 0.96,
    }).addTo(group);

    const start = coordinates[0];
    const end = coordinates[coordinates.length - 1];
    L.circleMarker(start, {
      radius: 6,
      color: "#d1fae5",
      fillColor: "#10b981",
      fillOpacity: 1,
      weight: 2,
    })
      .bindTooltip("Início")
      .addTo(group);
    L.circleMarker(end, {
      radius: 6,
      color: "#fef3c7",
      fillColor: "#f59e0b",
      fillOpacity: 1,
      weight: 2,
    })
      .bindTooltip("Fim")
      .addTo(group);

    map.fitBounds(line.getBounds(), { padding: [32, 32] });
  }, [coordinates, comparisonCoordinates, showComparisonOverlay, defaultCenter.lat, defaultCenter.lng]);

  return <div ref={containerRef} className="h-[420px] w-full rounded-lg" />;
}

export function RouteMap({
  coordinates,
  comparisonCoordinates,
  showComparisonOverlay,
  defaultCenter,
  quotaExceeded,
}: RouteMapProps) {
  const [mapTypeId, setMapTypeId] = useState<MapTypeOption>("terrain");
  const useGoogle = Boolean(GMAPS_API_KEY) && !quotaExceeded;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <span>
            {useGoogle ? "Google Maps Platform" : "OpenStreetMap (Fallback Leaflet)"}
          </span>
          {coordinates.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">
                {coordinates.length} pontos GPS
              </span>
            </>
          )}
        </div>

        {useGoogle && (
          <div className="flex items-center gap-1 rounded-lg border border-white/10 bg-black/35 p-0.5">
            {(
              [
                { id: "roadmap", label: "Mapa" },
                { id: "terrain", label: "Relevo" },
                { id: "hybrid", label: "Satélite" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setMapTypeId(opt.id)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  mapTypeId === opt.id
                    ? "bg-emerald-500 text-slate-950"
                    : "text-slate-300 hover:text-white"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="relative h-[420px] w-full overflow-hidden rounded-lg border border-white/10 bg-[#0b0f16]">
        {useGoogle ? (
          <APIProvider apiKey={GMAPS_API_KEY} language="pt-BR" region="BR">
            <GoogleMap
              mapId="DEMO_MAP_ID"
              internalUsageAttributionIds={["gmp_mcp_codeassist_v1_aistudio"]}
              defaultCenter={defaultCenter}
              defaultZoom={12}
              mapTypeId={mapTypeId}
              gestureHandling="greedy"
              streetViewControl={false}
              mapTypeControl={false}
              fullscreenControl={true}
              style={{ width: "100%", height: "100%" }}
            >
              <GoogleRouteOverlays
                coordinates={coordinates}
                comparisonCoordinates={comparisonCoordinates}
                showComparisonOverlay={showComparisonOverlay}
                mapTypeId={mapTypeId}
                defaultCenter={defaultCenter}
              />
            </GoogleMap>
          </APIProvider>
        ) : (
          <LeafletFallbackMap
            coordinates={coordinates}
            comparisonCoordinates={comparisonCoordinates}
            showComparisonOverlay={showComparisonOverlay}
            defaultCenter={defaultCenter}
          />
        )}

        {coordinates.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center px-4">
            <div className="rounded-lg border border-white/10 bg-[#07090d]/85 px-3.5 py-2 text-center text-xs text-slate-300 backdrop-blur-sm">
              Envie um arquivo .FIT para traçar o percurso GPS e pontos de início e fim.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
