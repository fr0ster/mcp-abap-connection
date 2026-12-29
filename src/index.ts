// Types - re-exported from the contract packages, under the names this
// package has always published them by.

export type {
  IWebSocketCloseInfo,
  IWebSocketConnectOptions,
  IWebSocketMessageEnvelope,
  IWebSocketMessageHandler,
  IWebSocketTransport,
} from '@mcp-abap-adt/interfaces-network';
// IAuthProvider is deliberately NOT re-exported. It lives in
// @mcp-abap-adt/interfaces-auth and a consumer imports it from there — the same rule
// the session-lifecycle vocabulary follows below, and for the same reason: two
// names for one contract let the two drift.
export type {
  SapAuthType,
  SapConfig,
  SapConnectionType,
  SapHttpConfig,
  SapRfcConfig,
} from './config/sapConfig.js';
// Config utilities
export { sapConfigSignature } from './config/sapConfig.js';
// Interfaces - re-exported from interfaces package with backward compatibility aliases
export type {
  AbapConnection,
  AbapRequestOptions,
} from './connection/AbapConnection.js';
export { AdtCloudConnector } from './connection/AdtCloudConnector.js';
export { AdtOnPremConnector } from './connection/AdtOnPremConnector.js';
export {
  type AuthRefusalMoment,
  AuthRefusedError,
  WireLogonError,
  WireSessionLostError,
} from './connection/authErrors.js';
export type { IWireBodyLogOptions } from './connection/bodyLimit.js';
export { CloudHttpTransport } from './connection/CloudHttpTransport.js';
// The recommended way to build a connection: the system and the wire stated,
// a new instance per session.
export {
  type CloudHttpSpec,
  type ConnectionSpec,
  type CreatedConnection,
  createConnection,
  type OnPremHttpSpec,
  type OnPremRfcSpec,
} from './connection/createConnection.js';
// The session lifecycle vocabulary — ISessionLifecycleAware, ADT_SESSION_ERROR —
// is deliberately NOT exported here. It lives in @mcp-abap-adt/interfaces-adt-connection, and a
// consumer imports it from there: re-exporting a contract type gives it two
// names and lets the two drift.
// Connection classes - only final implementations
// Deprecated aliases for backward compatibility
// CSRF configuration
export { CSRF_CONFIG, CSRF_ERROR_MESSAGES } from './connection/csrfConfig.js';
export {
  GenericWebSocketTransport,
  type IWebSocketFactory,
  type IWebSocketLike,
} from './connection/GenericWebSocketTransport.js';
// The transport axis. Both ends are objects, so a caller can name either.
export {
  type HttpClientAgents,
  type HttpClientFactory,
  HttpTransport,
  nodeHttpClient,
} from './connection/HttpTransport.js';
export type {
  IAdtEstablishContext,
  IAdtSessionContext,
  IAdtTransport,
  IAdtTransportRequest,
  IAdtTransportResponse,
  ICloudTransport,
  IOnPremTransport,
} from './connection/IAdtTransport.js';
export { LegacyOnPremHttpTransport } from './connection/LegacyOnPremHttpTransport.js';
export { OnPremHttpTransport } from './connection/OnPremHttpTransport.js';
export {
  type IRfcConversation,
  type IRfcTransportOptions,
  type RfcConversationFactory,
  RfcTransport,
} from './connection/RfcTransport.js';
// The front door to the RFC wire: the derivation a consumer would otherwise
// copy, and the SDK loaded only when a conversation is opened.
export {
  type RfcAddress,
  type RfcConnectionParams,
  type RfcMessageServerParams,
  rfcConversationFrom,
  rfcParamsFrom,
} from './connection/rfcConversation.js';
export type { ILogger } from './logger.js';
