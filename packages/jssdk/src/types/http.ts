import type { LoggerInterface } from './logger'
import type { Result } from '../core/result'
import type { AjaxResult } from '../core/http/ajax-result'
import type { PayloadTime } from './payloads'
import type { RestrictionParams, RestrictionManagerStats } from './limiters'
import type { ApiVersion } from './b24'
import type { FilterV3Group } from '../tools/filter-v3'
import type { AxiosInstance, AxiosRequestConfig } from 'axios'
import type { HTTP_OPTION_KEYS } from '../core/http/http-options'

/**
 * Types for HTTP communication with the Bitrix24 REST API: call parameters (filtering, ordering,
 * pagination for both v2 and v3), batch command formats, and the core `TypeHttp` client interface.
 */

/**
 * `restApi:v2` filter — a prefix-operator dialect keyed by field, where the
 * operator is encoded in the key, e.g. `{ '>id': 100, '%NAME': 'Iv' }`.
 */
export type TypeFilterV2 = Record<string, unknown>

/**
 * `restApi:v3` filter — an array of `[field, operator, value]` triples (joined
 * with AND at the top level), e.g. `[['id', '>', 100], ['stageId', '=', 'NEW']]`.
 * The two-element `[field, value]` shorthand means equality (`['id', 94]` is
 * `['id', '=', 94]`); the portal documents and accepts it (#570).
 * Nested AND/OR/NOT groups are allowed too, so the output of the `FilterV3`
 * builder (`FilterV3.build(...)`) assigns directly.
 */
export type TypeFilterV3 = Array<[string, string, unknown] | [string, unknown] | FilterV3Group>

export type StageCategoryFilter = ['categoryId', '=', number]

export type TypeCallParams = {
  order?: Record<string, 'ASC' | 'DESC' | 'asc' | 'desc' | string>
  filter?: TypeFilterV2 | TypeFilterV3 | StageCategoryFilter
  select?: string[]
  params?: Record<string, unknown> // @see tasks.task.list
  /**
   * Used only in Api:V2
   */
  start?: number
  /**
   * Used only in Api:V3
   */
  pagination?: {
    limit?: number
    /**
     * Minimum 1
     */
    page?: number
    /**
     * You need to use either `page` or `offset`. There's no point in using both.
     */
    offset?: number
  }
  /**
   * Used only in Api:V3 — keyset (`tail`) pagination cursor.
   * `value` is the last seen value of `field`; `0` (or the type minimum) on the
   * first page. `order` defaults to `asc`; `limit` behaves as it does on
   * `pagination` — it defaults to 50 and is a **request**, since each method
   * applies its own maximum. `tasks.task.list` answers 50 whatever is asked,
   * measured with 60 rows available, and the short page carries no signal that
   * it was capped.
   */
  cursor?: {
    field: string
    value: number | string
    order?: 'ASC' | 'DESC' | 'asc' | 'desc' | string
    limit?: number
  }
  [key: string]: unknown
}

/**
 * Per-version specialisation of {@link TypeCallParams} that types the request-side
 * `filter` for `restApi:v2` (prefix-operator object) and drops the v3-only
 * `pagination` / `cursor` fields. The permissive `[key: string]: unknown` index
 * signature is retained, so existing call sites keep compiling — its value type
 * narrowed from `any` in 3.0.0 (#279), but the signature itself stays.
 */
export type TypeCallParamsV2 = Omit<TypeCallParams, 'filter' | 'pagination' | 'cursor'> & {
  filter?: TypeFilterV2
}

/**
 * Per-version specialisation of {@link TypeCallParams} that types the request-side
 * `filter` for `restApi:v3` and drops the v2-only `start` field. The preferred
 * v3 shape is the array of triples / groups ({@link TypeFilterV3}); the v2-style
 * object ({@link TypeFilterV2}) is still accepted for backward compatibility.
 * The permissive `[key: string]: unknown` index signature is retained, so existing
 * call sites keep compiling — its value type narrowed from `any` in 3.0.0 (#279),
 * but the signature itself stays.
 */
export type TypeCallParamsV3 = Omit<TypeCallParams, 'filter' | 'start'> & {
  filter?: TypeFilterV3 | TypeFilterV2 | StageCategoryFilter
}

/**
 * What the transport sends for a `batch` CALL — not call params.
 *
 * `TypeHttp.call` types its `params` as {@link TypeCallParams}, and the batch
 * request rides through it: `{ halt, cmd }` is neither a filter nor a select,
 * and it type-checks today only because of the permissive index signature. This
 * type names the shape so the intent is visible at the two callsites that build
 * it (`core/http/v2.ts`, `core/http/v3.ts`), and so the eventual narrowing of
 * that index signature has something to point at.
 *
 * `cmd` is `unknown` because its shape is mode-specific — a string array or a
 * `Record<string, string>` of `method?query` lines, depending on whether the
 * caller used array or named commands. `buildCommands` owns that decision.
 *
 * `restApi:v3` has no envelope: it sends the commands as the request body, with
 * no `halt` (per-command `parallel` replaces it), so there is nothing to name on
 * that side — see the comment at its callsite in `core/http/v3.ts`.
 */
export type BatchRequestEnvelopeV2 = {
  /** `1` stops the batch at the first failing command, `0` runs them all. */
  halt: 0 | 1
  cmd: unknown
}

// region Batch interface ////
/**
 * Options for batch calls
 */
export interface ICallBatchOptions {
  /**
   * Whether to stop execution on the first error
   * @default true
   */
  isHaltOnError?: boolean
  /**
   * Unique request identifier for tracking and debugging — sent as the `bx24_request_id` query parameter. It does not deduplicate anything; for that see `idempotencyKey` (restApi:v3).
   */
  requestId?: string
}

/**
 * Result of the batch call
 */
export interface ICallBatchResult<T = unknown> {
  result?: Map<string | number, AjaxResult<T>>
  time?: PayloadTime
}

/**
 * Wire shape of one batch command. Built by the SDK from {@link CommandObject};
 * a caller never writes it.
 */
export type BatchCommandV3 = {
  method: string
  /**
   * The command's arguments as the portal names them. Built from
   * `CommandObject.params` — on `restApi:v3` it is sent under this name, on
   * `restApi:v2` it is serialised into the `cmd` querystring instead.
   */
  query?: Record<string, unknown>
  as?: string
  parallel?: boolean
}

export type CommandTuple<M extends string = string, P = undefined | TypeCallParams> = [M, P?]
/**
 * Object form of a batch command. The `as`, `parallel`, and `params.cursor` / `params.pagination`
 * fields are supported in API v3 only; `params.start` is the v2 equivalent for offset pagination.
 *
 * **`params` is the only key read for a command's arguments.** The portal's v3
 * reference calls them `query`, and the SDK writes that wire name for you — so a
 * command written with `query` loses its arguments silently: it goes out empty,
 * the portal answers HTTP 200, and the result is whatever the method returns by
 * default. TypeScript catches a fresh object literal; for everyone else the SDK
 * warns at run time (#461).
 */
export interface CommandObject<M extends string = string, P = undefined | TypeCallParams> { method: M, params?: P, as?: string, parallel?: boolean }
export type CommandUniversal<M extends string = string, P = undefined | TypeCallParams>
  = | CommandTuple<M, P>
    | CommandObject<M, P>

// 1. Array of arrays
export type BatchCommandsArrayUniversal<M extends string = string, P = undefined | TypeCallParams> = CommandTuple<M, P>[]

// 2. Array of objects
export type BatchCommandsObjectUniversal<M extends string = string, P = undefined | TypeCallParams> = CommandObject<M, P>[]

// 3. Object with named commands
export type BatchNamedCommandsUniversal<
  K extends string | number | symbol = string,
  M extends string = string,
  P = undefined | TypeCallParams
> = Record<K, CommandObject<M, P> | CommandTuple<M, P>>

// 4. Universal
export type BatchCommandsUniversal<M extends string = string, P = undefined | TypeCallParams> = CommandUniversal<M, P>[]
// endregion ////

/**
 * Interface for Request id generator
 */
export interface IRequestIdGenerator {
  getRequestId(): string
  getHeaderFieldName(): string
  getQueryStringParameterName(): string
  getQueryStringSdkParameterName(): string
}

/**
 * The idempotency headers of one response, as far as a caller may see them.
 *
 * Lives here rather than beside the transport so consumers can name the type:
 * `types/http` is re-exported from the package entry point, `abstract-http`
 * is not.
 */
export type AjaxIdempotency = {
  /** The key the portal echoed back, when it echoed one. */
  key?: string
  /** `true` only when the portal marked the body as a replayed response. */
  replayed: boolean
}

/**
 * Axios settings a caller may hand the SDK at construction, merged over the
 * SDK's own defaults for both transports.
 *
 * The key this exists for is `adapter`: in a browser the SDK asks for `fetch`,
 * because axios would otherwise walk `['xhr', 'http', 'fetch']` and take XHR by
 * list order. Pass `{ adapter: 'xhr' }` to go back, or name any adapter axios
 * accepts.
 *
 * Deliberately a narrow slice of `AxiosRequestConfig` rather than the whole
 * thing. `baseURL`, `transformRequest`, `paramsSerializer` and `validateStatus`
 * are how the SDK talks to the portal — a `transformRequest` here
 * replaces the request body wholesale, with no error on either side and a
 * portal-side failure only — so they are not offered, and a key outside the list
 * is **dropped at construction** rather than merely rejected by the compiler:
 * excess-property checking does not fire on a variable, and plain JavaScript has
 * no compiler at all. The dropped names are logged. Anything outside this list
 * is still reachable after construction through
 * `getHttpClient(version).ajaxClient.defaults`, where it reads as the
 * deliberate act it is.
 *
 * `headers` is not offered here either, and this type rejects it — but the
 * transport still merges a `headers` object that reaches it from untyped code or
 * from a direct `new HttpV2(...)`, as it has since #144.
 */
export type TypeHttpOptions = Pick<
  AxiosRequestConfig,
  typeof HTTP_OPTION_KEYS[number]
>

/**
 * Per-request transport options — the things that belong to one call rather
 * than to the client instance, and so cannot live in the constructor headers
 * or in `ajaxClient.defaults`.
 */
export type TypeCallOptions = {
  /**
   * `Idempotency-Key` header for a `restApi:v3` write.
   *
   * An arbitrary string that names one business operation. The portal caches
   * the successful response against it for 24 hours: a repeat with the same key
   * **and the same body** returns the cached response instead of executing the
   * method again, and marks it with `Idempotent-Replayed: true` — readable back
   * through `AjaxResult.isIdempotentReplay()`. The same key sent with a
   * different body is refused with HTTP 422
   * `BITRIX_REST_V3_EXCEPTION_IDEMPOTENCYKEYREUSEDEXCEPTION`.
   *
   * Opt-in and never generated by the SDK: the dedup scope is
   * webhook/application x user x method, so a key minted inside one process
   * says nothing to another process retrying the same operation — only the
   * caller knows the operation's identity. It is also not wired into the retry
   * loop, because the portal stores the response only on success, and two
   * requests carrying the same key simultaneously may both execute.
   *
   * `restApi:v2` ignores the header, so the v2 transport drops it and warns
   * rather than sending a key the caller would believe protects them.
   *
   * Single calls only. `batch` does not carry a key: the portal's mechanism
   * names one operation, and a batch is many — whether a key on a v3 batch
   * replays the whole batch has not been measured, so the SDK does not offer
   * it rather than guess.
   *
   * @see https://apidocs.bitrix24.ru/api-reference/rest-v3.html — section
   *   «Повторный вызов без дублей»
   */
  idempotencyKey?: string
}

/**
 * Interface for HTTP client
 */
export type TypeHttp = {
  apiVersion: ApiVersion
  ajaxClient: AxiosInstance

  setLogger(logger: LoggerInterface): void
  getLogger(): LoggerInterface

  /**
   * Executing batch queries
   */
  batch<T = unknown>(
    calls: BatchCommandsArrayUniversal | BatchCommandsObjectUniversal | BatchNamedCommandsUniversal,
    options?: ICallBatchOptions
  ): Promise<Result<ICallBatchResult<T>>>

  /**
   * Calling the RestApi function
   * @param method - REST API method name
   * @param params - Parameters for the method.
   * @param requestId - Request id
   * @param options - Per-request transport options, see {@link TypeCallOptions}
   * @returns Promise with AjaxResult
   */
  call<T = unknown>(
    method: string,
    params: TypeCallParams,
    requestId?: string,
    options?: TypeCallOptions
  ): Promise<AjaxResult<T>>

  /**
   * Sets the restriction parameters
   */
  setRestrictionManagerParams(params: RestrictionParams): Promise<void>

  /**
   * Returns the current constraint settings
   */
  getRestrictionManagerParams(): RestrictionParams

  /**
   * Returns job statistics
   */
  getStats(): RestrictionManagerStats & {
    adaptiveDelayAvg: number
    errorCounts: Record<string, number>
    totalRequests: number
    successfulRequests: number
    failedRequests: number
    totalDuration: number
    byMethod: Map<string, { count: number, totalDuration: number }>
    lastErrors: { method: string, error: string, timestamp: number }[]
  }

  /**
   * Resets limiters and statistics
   */
  reset(): Promise<void>

  /**
   * On|Off warning about client-side query execution
   * @param {boolean} value
   * @param {string} message
   */
  setClientSideWarning(value: boolean, message: string): void
}
