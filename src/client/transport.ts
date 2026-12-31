/** How a request gets to the server. In the app for phones the server is in the page itself: src/phone/instead/client/transport.ts. */
export const send = (path: string, init: RequestInit): Promise<Response> => fetch(`/api${path}`, init);
