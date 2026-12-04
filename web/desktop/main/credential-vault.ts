import { safeStorage } from "electron";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

type StoredCredential = {
    encrypted: string;
    origins: string[];
};

type CredentialFile = Record<string, StoredCredential>;

const CREDENTIAL_ID_PATTERN = /^[\w:.-]{1,180}$/;
const MAX_SECRET_LENGTH = 32_768;

export class CredentialVault {
    private credentials: CredentialFile = {};
    private loaded = false;
    private mutationQueue: Promise<void> = Promise.resolve();

    constructor(private readonly filePath: string) {}

    async initialize() {
        await mkdir(path.dirname(this.filePath), { recursive: true });
        const data = await readFile(this.filePath, "utf8").catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return "{}";
            throw error;
        });
        const parsed = JSON.parse(data) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("桌面凭据文件格式无效");
        this.credentials = parsed as CredentialFile;
        this.loaded = true;
    }

    has(id: string) {
        this.assertLoaded();
        this.validateId(id);
        return Boolean(this.credentials[id]);
    }

    list() {
        this.assertLoaded();
        return Object.keys(this.credentials);
    }

    set(id: string, secret: string, origins: string[]) {
        this.assertLoaded();
        this.validateId(id);
        if (typeof secret !== "string" || secret.length > MAX_SECRET_LENGTH) throw new Error("凭据长度无效");
        const normalizedOrigins = [...new Set(origins.map((origin) => this.validateOrigin(origin)))];
        return this.enqueue(async () => {
            if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows 安全凭据存储不可用，未保存密钥");
            const encrypted = safeStorage.encryptString(secret).toString("base64");
            const next = { ...this.credentials, [id]: { encrypted, origins: normalizedOrigins } };
            await this.write(next);
            this.credentials = next;
        });
    }

    bindOrigin(id: string, origin: string) {
        this.assertLoaded();
        this.validateId(id);
        const validatedOrigin = this.validateOrigin(origin);
        return this.enqueue(async () => {
            const existing = this.credentials[id];
            if (!existing) return;
            const next = {
                ...this.credentials,
                [id]: { ...existing, origins: [...new Set([...existing.origins, validatedOrigin])] },
            };
            await this.write(next);
            this.credentials = next;
        });
    }

    remove(id: string) {
        this.assertLoaded();
        this.validateId(id);
        return this.enqueue(async () => {
            if (!(id in this.credentials)) return;
            const next = { ...this.credentials };
            delete next[id];
            await this.write(next);
            this.credentials = next;
        });
    }

    resolveForApi(id: string) {
        return this.decrypt(id);
    }

    resolveForOrigin(id: string, origin: string) {
        const credential = this.credentials[id];
        if (!credential || !credential.origins.includes(origin)) throw new Error("该服务地址未获此密钥授权");
        return this.decrypt(id);
    }

    private decrypt(id: string) {
        this.assertLoaded();
        this.validateId(id);
        const credential = this.credentials[id];
        if (!credential) throw new Error("桌面凭据不存在，请重新配置");
        if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows 安全凭据存储不可用");
        return safeStorage.decryptString(Buffer.from(credential.encrypted, "base64"));
    }

    private async write(next: CredentialFile) {
        const tempPath = `${this.filePath}.tmp`;
        await writeFile(tempPath, JSON.stringify(next), { encoding: "utf8", flag: "w" });
        try {
            await rename(tempPath, this.filePath);
        } catch (error) {
            await rm(tempPath, { force: true });
            throw error;
        }
    }

    private enqueue(operation: () => Promise<void>) {
        const result = this.mutationQueue.catch(() => undefined).then(operation);
        this.mutationQueue = result.catch(() => undefined);
        return result;
    }

    private validateId(value: string) {
        if (typeof value !== "string" || !CREDENTIAL_ID_PATTERN.test(value)) throw new Error("凭据标识无效");
    }

    private validateOrigin(value: string) {
        const url = new URL(value);
        if (url.protocol !== "https:" && !(url.protocol === "http:" && this.isLocalHost(url.hostname))) {
            throw new Error("密钥只允许用于 HTTPS 或本机 HTTP 服务");
        }
        if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("服务地址必须是 origin");
        return url.origin;
    }

    private isLocalHost(hostname: string) {
        const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (host === "localhost" || host === "::1" || host.endsWith(".local")) return true;
        const parts = host.split(".").map(Number);
        if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
        return parts[0] === 10 || parts[0] === 127 ||
            parts[0] === 192 && parts[1] === 168 ||
            parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31 ||
            parts[0] === 169 && parts[1] === 254;
    }

    private assertLoaded() {
        if (!this.loaded) throw new Error("桌面凭据存储尚未初始化");
    }
}
