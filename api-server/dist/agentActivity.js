"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createActivityContext = createActivityContext;
exports.truncateDetail = truncateDetail;
const crypto_1 = require("crypto");
function createActivityContext(generationId, projectId, publish) {
    return {
        generationId,
        projectId,
        emit: (input) => {
            const event = {
                ...input,
                status: input.status || 'running',
                id: (0, crypto_1.randomUUID)(),
                timestamp: Date.now(),
                generationId,
                projectId,
            };
            // Publishing must never break generation: swallow sync/async errors.
            try {
                const result = publish(event);
                if (result instanceof Promise)
                    result.catch(() => { });
            }
            catch {
                // ignore
            }
        },
    };
}
function truncateDetail(text, max = 300) {
    const clean = String(text).replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
