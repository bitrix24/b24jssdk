import { AbstractAction } from '../abstract-action'
import { SdkError } from '../../sdk-error'
import { keysetPaginate, KeysetPaginationError } from './_keyset-paginate'
import type { ListOptionsV3 } from './_list-pagination'
import { listPagination } from './_list-pagination'

export type ActionFetchListV3 = ListOptionsV3

/**
 * Calls a REST API list method and returns an async generator for efficient large data retrieval. `restApi:v3`
 *
 * Iterates through all pages using offsets for CRM pipeline stages and keyset pagination otherwise, yielding
 * each page as an array, allowing callers to process records incrementally without holding the
 * entire dataset in memory. Unlike `CallListV3`, which accumulates all pages before returning,
 * this class exposes an `AsyncGenerator` so processing can begin as soon as the first page
 * arrives. Compared to `FetchListV2`, it uses v3-style array filter syntax and supports the
 * `limit` option (a requested page size; the server applies its own per-method
 * maximum).
 */
export class FetchListV3 extends AbstractAction {
  /**
   * Calls a REST API list method and returns an async generator, for walking a
   * large dataset without holding all of it in memory.
   *
   * **Every option is documented on the [fetchList v3 page](https://bitrix24.github.io/b24jssdk/docs/working-with-the-rest-api/fetch-list-rest-api-ver3/),
   * and each one on {@link ActionFetchListV3}.** Not repeated here: nothing
   * watches a sentence in a comment, while the page is link-checked and its
   * code compiled on every CI run.
   *
   * What matters while editing this file:
   *
   * - CRM pipeline stages use offsets and a single categoryId equality.
   * - For other methods the cursor only advances if rows arrive sorted by `cursorIdKey` ascending,
   *   so the walk writes its own `order` and strips a caller's with a `warning`.
   * - `idKey` reads the RESPONSE, `cursorIdKey` writes the REQUEST, and the two
   *   fail differently. A wrong `cursorIdKey` means the page condition never
   *   matches, the same page keeps arriving, and the walk stops with
   *   `JSSDK_ACTION_CURSOR_STALLED`
   *   (the cursor error names the usual causes). A wrong `idKey` is quieter: if the value
   *   cannot be read as a number the walk warns and stops short, and if it
   *   names a *different numeric* field it advances a cursor the request never
   *   sorts by — which skips rows rather than reporting anything.
   * - End of data is decided against the largest page seen, never against
   *   `limit`, which methods are free to cap below the ask. The rule lives in
   *   {@link keysetPaginate}, which this delegates to.
   * - `maxPages` never ends a walk silently. Every page up to the ceiling has
   *   already been yielded and is the consumer's; the throw is what stops a
   *   truncated walk from reading as a finished one.
   *
   * @template T - The type of items in the returned arrays (default is `unknown`).
   * @param {ActionFetchListV3} options - every field is documented on the type.
   * @returns {AsyncGenerator<T[]>} An async generator yielding one page of rows
   *     at a time until the dataset is exhausted.
   *
   * @example
   * import { Text } from '@bitrix24/b24jssdk'
   *
   * interface MainEventLogItem { id: number, userId: number }
   * const sixMonthAgo = new Date()
   * sixMonthAgo.setMonth((new Date()).getMonth() - 6)
   * sixMonthAgo.setHours(0, 0, 0)
   * const generator = b24.actions.v3.fetchList.make<MainEventLogItem>({
   *   method: 'main.eventlog.list',
   *   params: {
   *     filter: [
   *      ['timestampX', '>=', Text.toB24Format(sixMonthAgo)] // created at least 6 months ago
   *     ],
   *     select: ['id', 'userId']
   *   },
   *   idKey: 'id',
   *   customKeyForResult: 'items',
   *   requestId: 'eventlog-123',
   *   limit: 60
   * })
   *
   * for await (const chunk of generator) {
   *   // Process chunk (e.g., save to database, analyze, etc.)
   *   console.log(`Processing ${chunk.length} items`)
   * }
   */
  public override async* make<T = unknown>(options: ActionFetchListV3): AsyncGenerator<T[]> {
    const strategy = listPagination(options, 'fetchList.make', this._logger)
    try {
      yield* keysetPaginate<T>(this._b24, this._logger, strategy)
    } catch (error) {
      if (error instanceof KeysetPaginationError) {
        throw new SdkError({
          code: 'JSSDK_CORE_B24_FETCH_LIST_METHOD_API_V3',
          description: `API Error: ${error.messages.join('; ')}`,
          status: 500
        })
      }
      throw error
    }
  }
}
