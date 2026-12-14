// Dev builds (YOLO_DEV=1 in build.mjs) replace these two globals at bundle
// time. Release builds leave them undefined and get the defaults below.
declare const __YOLO_WS_PORT__: number | undefined;
declare const __YOLO_BUILD_ID__: string | undefined;

export const WS_PORT = typeof __YOLO_WS_PORT__ === "undefined" ? 8765 : __YOLO_WS_PORT__;
export const BUILD_ID = typeof __YOLO_BUILD_ID__ === "undefined" ? "release" : __YOLO_BUILD_ID__;
