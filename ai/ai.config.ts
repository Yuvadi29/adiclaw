import { createInferenceModel } from "../inference/adapter";
import type { InferenceMode } from "../inference/types";

/** The session's model for an AI SDK call. */
export function getAgentModel(mode?: InferenceMode) {
    return createInferenceModel(mode);
}
