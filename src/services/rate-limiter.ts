/**
 * AT Protocol Rate Limiter & Resilient Fetch Utility
 *
 * Implements:
 * 1. Zero-delay execution when rate limit headroom is healthy.
 * 2. Proportional smoothing when remaining quota drops low (< 20 remaining).
 * 3. Automatic retry with exact backoff if HTTP 429 is encountered using RateLimit-Reset / Retry-After headers.
 */
export class RateLimiter {
	private static remaining: number = 3000;
	private static resetTimestamp: number = 0; // Unix epoch ms
	private static lastRequestTime: number = 0;

	/**
	 * Executes fetch with rate limit header tracking and automatic 429 retry backoff.
	 */
	static async fetchWithRateLimit(url: string, init?: RequestInit, maxRetries = 3): Promise<Response> {
		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			await this.throttleIfNeeded();

			try {
				this.lastRequestTime = Date.now();
				const response = await fetch(url, init);

				this.updateRateLimitState(response.headers);

				if (response.status === 429) {
					if (attempt < maxRetries) {
						const waitMs = this.calculate429WaitMs(response.headers, attempt);
						await new Promise(r => setTimeout(r, waitMs));
						continue;
					} else {
						throw new Error('Rate limit exceeded (HTTP 429). Max retries reached.');
					}
				}

				return response;
			} catch (err: any) {
				if (err?.message?.includes('Rate limit') || attempt === maxRetries) {
					throw err;
				}
				// For network errors on retries, do a small exponential backoff
				await new Promise(r => setTimeout(r, 200 * Math.pow(2, attempt)));
			}
		}

		throw new Error('Request failed after max retries.');
	}

	/**
	 * Only throttles if rate limit remaining is critically low (<= 5 calls remaining before reset).
	 * In all other normal states, executes instantly with zero artificial delay.
	 */
	private static async throttleIfNeeded(): Promise<void> {
		const now = Date.now();

		if (this.resetTimestamp > now && this.remaining <= 5) {
			const msUntilReset = this.resetTimestamp - now;
			const safeInterval = Math.ceil(msUntilReset / Math.max(1, this.remaining));
			const elapsedSinceLast = now - this.lastRequestTime;

			if (elapsedSinceLast < safeInterval) {
				const delay = Math.min(safeInterval - elapsedSinceLast, 1500);
				if (delay > 0) {
					await new Promise(r => setTimeout(r, delay));
				}
			}
		}
	}

	/**
	 * Inspects ATProto standard rate limit headers from server responses.
	 */
	private static updateRateLimitState(headers: Headers) {
		const remainingHeader = headers.get('ratelimit-remaining') || headers.get('RateLimit-Remaining');
		const resetHeader = headers.get('ratelimit-reset') || headers.get('RateLimit-Reset');

		if (remainingHeader !== null) {
			const parsedRem = parseInt(remainingHeader, 10);
			if (!isNaN(parsedRem)) {
				this.remaining = parsedRem;
			}
		}

		if (resetHeader !== null) {
			const parsedReset = parseInt(resetHeader, 10);
			if (!isNaN(parsedReset)) {
				// ATProto RateLimit-Reset header is a Unix epoch timestamp in seconds
				this.resetTimestamp = parsedReset * 1000;
			}
		}
	}

	/**
	 * Calculates exact milliseconds to wait when 429 is encountered.
	 */
	private static calculate429WaitMs(headers: Headers, attempt: number): number {
		const retryAfter = headers.get('retry-after') || headers.get('Retry-After');
		if (retryAfter) {
			const seconds = parseFloat(retryAfter);
			if (!isNaN(seconds) && seconds > 0) {
				return Math.min(seconds * 1000 + 100, 15000);
			}
		}

		const resetHeader = headers.get('ratelimit-reset') || headers.get('RateLimit-Reset');
		if (resetHeader) {
			const resetEpochMs = parseInt(resetHeader, 10) * 1000;
			const delta = resetEpochMs - Date.now();
			if (delta > 0) {
				return Math.min(delta + 200, 15000);
			}
		}

		// Fallback exponential backoff: 500ms, 1000ms, 2000ms
		return Math.min(500 * Math.pow(2, attempt), 5000);
	}
}
