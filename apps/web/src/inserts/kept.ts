/**
 * The finished videos the app keeps on this computer after an upload that failed.
 */
import { requestBody } from '../api/client';

/**
 * Tells the app that nothing of a montage, or of one variation of it, will be asked for again.
 * Never waited for and never an error: the app removes them by itself within a day, and an older
 * one keeps none.
 */
export function forgetKeptMovies(id: string, variation?: number): void {
  void requestBody('/api/inserts/kept/forget', {
    id,
    ...(variation === undefined ? {} : { variation })
  }).catch(() => undefined);
}
