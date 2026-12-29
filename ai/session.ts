import type { AIProvider } from "./provider";

export interface AISession{
    provider: AIProvider;
    model: string;
    providerName: string;
    /** Let a local thinking model reason before it answers. Slower. */
    think?: boolean;
};

class SessionStore{
    private session: AISession = {
        provider: "openrouter",
        model: "",
        providerName: "",
    };

    set(session: AISession){
        this.session =session;
    }

    get(): AISession {
        return this.session;
    }
}

export const aiSession = new SessionStore();