import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Badge, Banner, Button, Dialog, Input, Select, Surface, Switch } from "@cloudflare/kumo";
import { Check, Copy } from "@phosphor-icons/react";
import { ErrorBanner } from "./ErrorBanner";
import { api, type ACLMode, type GlobalAccessMode, type ProxyConfig } from "../lib/api";
import { copyPlainText, triggerTextDownload } from "../lib/download";

interface SecurityTabProps {
  config: ProxyConfig | null;
  turnstileActive: boolean;
  onSaved: () => Promise<void>;
}

const INTERNAL_CIDR_GROUPS: ReadonlyArray<{
  title: string;
  items: ReadonlyArray<{ cidr: string; desc: string }>;
}> = [
  {
    title: "本机回环",
    items: [
      { cidr: "127.0.0.0/8", desc: "IPv4 本机回环" },
      { cidr: "::1/128", desc: "IPv6 本机回环" },
    ],
  },
  {
    title: "私有局域网 / VPN",
    items: [
      { cidr: "10.0.0.0/8", desc: "RFC 1918 私网；WireGuard、OpenVPN 等常见组网" },
      { cidr: "172.16.0.0/12", desc: "RFC 1918 私网；Docker 默认网桥、Cloudflare WARP" },
      { cidr: "192.168.0.0/16", desc: "RFC 1918 传统局域网" },
      { cidr: "10.8.0.0/24", desc: "OpenVPN 常见默认网段" },
      { cidr: "192.168.100.0/24", desc: "Nebula 常见示例网段" },
    ],
  },
  {
    title: "链路本地",
    items: [
      { cidr: "169.254.0.0/16", desc: "IPv4 链路本地 / APIPA" },
      { cidr: "fe80::/10", desc: "IPv6 链路本地" },
    ],
  },
  {
    title: "虚拟组网 / Mesh / 代理 TUN",
    items: [
      { cidr: "100.64.0.0/10", desc: "RFC 6598 CGNAT；Tailscale、Headscale、NetBird 等 Mesh 组网" },
      { cidr: "100.96.0.0/12", desc: "Cloudflare WARP / Cloudflare Mesh 默认 IPv4" },
      { cidr: "10.126.126.0/24", desc: "EasyTier 默认虚拟网段" },
      { cidr: "10.147.17.0/24", desc: "ZeroTier 常用虚拟网段" },
      { cidr: "198.18.0.0/15", desc: "Clash / Mihomo 等 TUN 模式虚拟网卡" },
      { cidr: "fc00::/7", desc: "IPv6 ULA 私有网段；ZeroTier、EasyTier 等 IPv6 组网" },
      { cidr: "fd7a:115c:a1e0::/48", desc: "Tailscale / Headscale IPv6" },
      { cidr: "2606:4700:0cf1:1000::/64", desc: "Cloudflare WARP / Cloudflare Mesh 默认 IPv6" },
    ],
  },
];

const INTERNAL_PRESET_SET = new Set(
  INTERNAL_CIDR_GROUPS.flatMap((group) => group.items.map((item) => item.cidr)),
);

function listToLines(items: string[] | undefined): string {
  return (items ?? []).join("\n");
}

function linesToList(raw: string): string[] {
  return raw
    .split(/\r?\n|,/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function formatKBpsHint(kbps: string): string {
  const n = Number(kbps);
  if (!Number.isFinite(n) || n <= 0) return "不限制";
  const mb = n / 1024;
  return `≈ ${mb.toFixed(mb >= 10 ? 1 : 2)} MB/s`;
}

const VALID_GLOBAL_ACCESS: ReadonlySet<string> = new Set([
  "any",
  "direct",
  "cdn",
  "internal",
]);

export function SecurityTab({ config, turnstileActive, onSaved }: SecurityTabProps) {
  // Panel & global ingress policy (split into two separate sections)
  const [panelDomain, setPanelDomain] = useState("");
  const [globalAccessMode, setGlobalAccessMode] = useState<GlobalAccessMode>("any");

  // Cloudflare Access & Turnstile configuration
  const [cfEnabled, setCfEnabled] = useState(false);
  const [cfTeamDomain, setCfTeamDomain] = useState("");
  const [cfAUD, setCfAUD] = useState("");
  const [turnstileEnabled, setTurnstileEnabled] = useState(false);
  const [turnstileSiteKey, setTurnstileSiteKey] = useState("");
  const [turnstileSecretKey, setTurnstileSecretKey] = useState("");
  const [hasExistingTurnstileSecret, setHasExistingTurnstileSecret] = useState(false);

  // HTTP request rate limit
  const [rateEnabled, setRateEnabled] = useState(true);
  const [rps, setRps] = useState("20");
  const [burst, setBurst] = useState("60");
  const [exemptCidrs, setExemptCidrs] = useState("");

  // Concurrent connection limit
  const [connEnabled, setConnEnabled] = useState(true);
  const [maxTotalConns, setMaxTotalConns] = useState("256");
  const [maxPerIPConns, setMaxPerIPConns] = useState("16");

  // Download bandwidth limit
  const [dlEnabled, setDlEnabled] = useState(false);
  const [globalKBps, setGlobalKBps] = useState("0");
  const [perIPKBps, setPerIPKBps] = useState("10240");

  // IP ACL (no active filter by default; lists empty by default)
  const [ipMode, setIpMode] = useState<ACLMode>("disabled");
  const [allowCidrs, setAllowCidrs] = useState("");
  const [blockCidrs, setBlockCidrs] = useState("");

  // Repo ACL
  const [repoMode, setRepoMode] = useState<ACLMode>("disabled");
  const [allowPatterns, setAllowPatterns] = useState("");
  const [blockPatterns, setBlockPatterns] = useState("");

  // Internal CIDRs (checkbox presets + optional custom CIDRs, empty by default)
  const [selectedPresetCidrs, setSelectedPresetCidrs] = useState<string[]>([]);
  const [customInternalCidrs, setCustomInternalCidrs] = useState("");

  // Trusted proxies & upstream
  const [trustedProxies, setTrustedProxies] = useState("");
  const [upstreamProxy, setUpstreamProxy] = useState("");
  const [tokenTTL, setTokenTTL] = useState("4m");
  const [dockerUser, setDockerUser] = useState("");
  const [dockerPass, setDockerPass] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [statusMsg, setStatusMsg] = useState("");

  // Export, backup & restore state
  const [exportBusy, setExportBusy] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewTitle, setPreviewTitle] = useState("");
  const [previewFilename, setPreviewFilename] = useState("");
  const [previewContent, setPreviewContent] = useState("");
  const [previewCopied, setPreviewCopied] = useState(false);

  const [restoreOpen, setRestoreOpen] = useState(false);
  const [restoreFilename, setRestoreFilename] = useState("");
  const [restoreContent, setRestoreContent] = useState("");
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState("");
  const restoreFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!config) return;
    setPanelDomain(config.panel.domain);
    setGlobalAccessMode(config.security.access_mode || "any");

    setCfEnabled(config.panel.cf_access.enabled);
    setCfTeamDomain(config.panel.cf_access.team_domain ?? "");
    setCfAUD(config.panel.cf_access.aud ?? "");
    const turnstile = config.panel.turnstile;
    const existingTurnstileSecret = Boolean(turnstile?.secret_key);
    setHasExistingTurnstileSecret(existingTurnstileSecret);
    setTurnstileEnabled(Boolean(turnstile?.site_key && existingTurnstileSecret));
    setTurnstileSiteKey(turnstile?.site_key ?? "");
    setTurnstileSecretKey("");

    setRateEnabled(config.security.rate_limit.enabled);
    setRps(String(config.security.rate_limit.requests_per_second));
    setBurst(String(config.security.rate_limit.burst));
    setExemptCidrs(listToLines(config.security.rate_limit.exempt_cidrs));

    setConnEnabled(config.security.connection_limit.enabled);
    setMaxTotalConns(String(config.security.connection_limit.max_concurrent_total));
    setMaxPerIPConns(String(config.security.connection_limit.max_concurrent_per_ip));

    setDlEnabled(config.security.download_limit.enabled);
    setGlobalKBps(String(config.security.download_limit.global_rate_kbps));
    setPerIPKBps(String(config.security.download_limit.per_ip_rate_kbps));

    setIpMode(config.security.ip_acl.mode || "disabled");
    setAllowCidrs(listToLines(config.security.ip_acl.allow_cidrs));
    setBlockCidrs(listToLines(config.security.ip_acl.block_cidrs));

    setRepoMode(config.security.repo_acl.mode || "disabled");
    setAllowPatterns(listToLines(config.security.repo_acl.allow_patterns));
    setBlockPatterns(listToLines(config.security.repo_acl.block_patterns));

    const loadedInternal = config.server.internal_cidrs ?? [];
    setSelectedPresetCidrs(loadedInternal.filter((c) => INTERNAL_PRESET_SET.has(c)));
    setCustomInternalCidrs(listToLines(loadedInternal.filter((c) => !INTERNAL_PRESET_SET.has(c))));

    setTrustedProxies(listToLines(config.server.trusted_proxies));

    setUpstreamProxy(config.upstream.proxy ?? "");
    setTokenTTL(config.upstream.token_cache_ttl || "4m");
    setDockerUser(config.upstream.docker_hub.username ?? "");
    setDockerPass(config.upstream.docker_hub.password ?? "");
  }, [config]);

  if (!config) {
    return (
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-6 text-sm text-kumo-subtle">
        正在加载项目与安全配置...
      </Surface>
    );
  }

  function togglePresetCidr(cidr: string, checked: boolean) {
    setSelectedPresetCidrs((prev) => {
      if (checked) {
        return prev.includes(cidr) ? prev : [...prev, cidr];
      }
      return prev.filter((c) => c !== cidr);
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!config) return;
    const cleanPanelDomain = panelDomain.trim().toLowerCase();
    if (!cleanPanelDomain || /\s/.test(cleanPanelDomain)) {
      setError("面板控制台域名无效");
      return;
    }

    const parsedRps = Number(rps);
    const parsedBurst = Number(burst);
    const parsedMaxTotal = Number(maxTotalConns);
    const parsedMaxPerIP = Number(maxPerIPConns);
    const parsedGlobalKBps = Number(globalKBps);
    const parsedPerIPKBps = Number(perIPKBps);

    if (!Number.isFinite(parsedRps) || parsedRps <= 0) {
      setError("每秒请求速率必须大于 0");
      return;
    }
    if (!Number.isInteger(parsedBurst) || parsedBurst < 1) {
      setError("突发容量（Burst）必须为大于等于 1 的整数");
      return;
    }
    if (!Number.isInteger(parsedMaxTotal) || parsedMaxTotal < 0 || !Number.isInteger(parsedMaxPerIP) || parsedMaxPerIP < 0) {
      setError("并发连接数上限必须为大于等于 0 的整数");
      return;
    }
    if (!Number.isInteger(parsedGlobalKBps) || parsedGlobalKBps < 0 || !Number.isInteger(parsedPerIPKBps) || parsedPerIPKBps < 0) {
      setError("下载速率限制（KB/s）必须为大于等于 0 的整数");
      return;
    }
    if (turnstileEnabled) {
      if (!turnstileSiteKey.trim()) {
        setError("启用 Turnstile 时必须填写 Site Key");
        return;
      }
      if (!turnstileSecretKey.trim() && !hasExistingTurnstileSecret) {
        setError("启用 Turnstile 时必须填写 Secret Key");
        return;
      }
    }

    const mergedInternalCidrs = Array.from(new Set([...selectedPresetCidrs, ...linesToList(customInternalCidrs)]));

    setSaving(true);
    setError("");
    setStatusMsg("");
    try {
      const next: ProxyConfig = {
        ...config,
        server: {
          ...config.server,
          trusted_proxies: linesToList(trustedProxies),
          internal_cidrs: mergedInternalCidrs,
        },
        panel: {
          ...config.panel,
          domain: cleanPanelDomain,
          turnstile: {
            site_key: turnstileEnabled ? turnstileSiteKey.trim() : "",
            secret_key: turnstileEnabled ? turnstileSecretKey.trim() : "",
          },
          cf_access: {
            enabled: cfEnabled,
            team_domain: cfTeamDomain.trim(),
            aud: cfAUD.trim(),
          },
        },
        upstream: {
          ...config.upstream,
          proxy: upstreamProxy.trim(),
          token_cache_ttl: tokenTTL.trim() || "4m",
          docker_hub: {
            username: dockerUser.trim(),
            password: dockerPass,
          },
        },
        security: {
          access_mode: globalAccessMode,
          rate_limit: {
            enabled: rateEnabled,
            requests_per_second: parsedRps,
            burst: parsedBurst,
            exempt_cidrs: linesToList(exemptCidrs),
          },
          connection_limit: {
            enabled: connEnabled,
            max_concurrent_total: parsedMaxTotal,
            max_concurrent_per_ip: parsedMaxPerIP,
          },
          download_limit: {
            enabled: dlEnabled,
            global_rate_kbps: parsedGlobalKBps,
            per_ip_rate_kbps: parsedPerIPKBps,
          },
          ip_acl: {
            mode: ipMode || "disabled",
            allow_cidrs: linesToList(allowCidrs),
            block_cidrs: linesToList(blockCidrs),
          },
          repo_acl: {
            mode: repoMode || "disabled",
            allow_patterns: linesToList(allowPatterns),
            block_patterns: linesToList(blockPatterns),
          },
        },
      };

      await api.putConfig({ config: next, clear_turnstile: !turnstileEnabled });
      setStatusMsg("项目配置与安全策略已保存并立即热生效");
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存项目配置失败");
    } finally {
      setSaving(false);
    }
  }

  async function handleExportAction(
    scope: "settings" | "backup",
    format: "yaml" | "json",
    openPreviewAfter = false,
  ) {
    setExportBusy(true);
    setError("");
    try {
      const res = await api.exportConfig({ scope, format });
      if (openPreviewAfter) {
        setPreviewTitle(scope === "backup" ? "系统完整备份 (YAML)" : `面板全部设置 (${format.toUpperCase()})`);
        setPreviewFilename(res.filename);
        setPreviewContent(res.text);
        setPreviewCopied(false);
        setPreviewOpen(true);
      } else {
        const mime = format === "json" ? "application/json;charset=utf-8" : "application/yaml;charset=utf-8";
        triggerTextDownload(res.filename, res.text, mime);
        setStatusMsg(
          scope === "backup"
            ? `已导出完整系统备份 ${res.filename}（含账号与密钥，请妥善保管）`
            : `已导出面板全部设置 ${res.filename}`,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "导出配置失败");
    } finally {
      setExportBusy(false);
    }
  }

  function handleRestoreFilePicked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setRestoreError("备份文件过大（最大支持 2MB）");
      setRestoreOpen(true);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setRestoreFilename(file.name);
      setRestoreContent(typeof reader.result === "string" ? reader.result : "");
      setRestoreError("");
      setRestoreOpen(true);
    };
    reader.onerror = () => {
      setRestoreError("读取本地文件失败");
      setRestoreOpen(true);
    };
    reader.readAsText(file);
  }

  async function handleConfirmRestore() {
    if (!restoreContent.trim()) {
      setRestoreError("请先上传或粘贴有效的 YAML / JSON 配置备份内容");
      return;
    }
    setRestoreBusy(true);
    setRestoreError("");
    setError("");
    setStatusMsg("");
    try {
      const res = await api.restoreConfig(restoreContent);
      setRestoreOpen(false);
      setRestoreContent("");
      setRestoreFilename("");
      setStatusMsg(
        res.users_preserved
          ? `已从配置导入恢复 ${res.domains_count} 条域名及全部安全设置（原账号凭据与密钥已自动保留）`
          : `已从完整备份恢复系统配置（共 ${res.domains_count} 条域名绑定，已即时生效）`,
      );
      await onSaved();
    } catch (err) {
      setRestoreError(err instanceof Error ? err.message : "恢复备份失败");
    } finally {
      setRestoreBusy(false);
    }
  }

  return (
    <>
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Top Save Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">项目与安全设置</h2>
          <p className="text-xs text-kumo-subtle">保存后立即热更新生效并写入配置文件。</p>
        </div>
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "保存中..." : "保存项目与安全设置"}
        </Button>
      </div>

      {error && <ErrorBanner title="配置校验失败" message={error} onDismiss={() => setError("")} />}
      {statusMsg && (
        <div role="status" className="rounded-md border border-kumo-line bg-kumo-elevated px-3 py-2 text-xs">
          {statusMsg}
        </div>
      )}

      {/* 1 & 2. Panel Settings & Global Access Mode (two independent cards side by side) */}
      <div className="grid gap-6 md:grid-cols-2">
        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold">面板设置</h3>
            <p className="mt-1 text-xs text-kumo-subtle">控制台域名与代理流量隔离。</p>
          </div>
          <Input
            label="面板控制台域名"
            value={panelDomain}
            onChange={(e) => setPanelDomain(e.target.value)}
            placeholder="proxihub.example.com"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Surface>

        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold">代理域名统一接入限制</h3>
            <p className="mt-1 text-xs text-kumo-subtle">全局默认策略，约束所有「跟随全局」代理域名。</p>
          </div>
          <div className="space-y-2">
            <Select
              label="全局代理接入限制（必须与域名解析方式一致）"
              hideLabel={false}
              value={globalAccessMode}
              onValueChange={(v) => {
                if (typeof v === "string" && VALID_GLOBAL_ACCESS.has(v)) {
                  setGlobalAccessMode(v as GlobalAccessMode);
                  if (v === "internal") {
                    requestAnimationFrame(() => {
                      document
                        .getElementById("internal-cidrs-section")
                        ?.scrollIntoView({ behavior: "smooth", block: "start" });
                    });
                  }
                }
              }}
            >
              <Select.Option value="any">不限（any）</Select.Option>
              <Select.Option value="direct">公网直连（direct）</Select.Option>
              <Select.Option value="cdn">公网代理（cdn）</Select.Option>
              <Select.Option value="internal">内网（请配置内网 IP/CIDR）</Select.Option>
            </Select>
            {globalAccessMode === "internal" && (
              <button
                type="button"
                onClick={() =>
                  document
                    .getElementById("internal-cidrs-section")
                    ?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
                className="text-xs text-kumo-subtle underline underline-offset-2 hover:text-kumo-default cursor-pointer"
              >
                前往配置内网网段 CIDR ↓
              </button>
            )}
          </div>
        </Surface>
      </div>

      {/* 3. Internal CIDRs Checkboxes, Trusted Proxies & Upstream */}
      <div id="internal-cidrs-section" className="scroll-mt-4">
        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-5">
          <div>
            <h3 className="text-base font-semibold">内网网段定义、可信代理与上游出站</h3>
            <p className="text-xs text-kumo-subtle">
              内网 CIDR 用于将客户端归类为「内网」通道，供「内网（internal）」接入限制判定，不等同于 IP 黑白名单。
            </p>
          </div>

          <div className="space-y-2">
            <div>
              <div className="text-xs font-medium">内网网段 CIDR（传统局域网 / VPN / 虚拟组网 / Mesh 组网）</div>
              <p className="mt-1 text-xs text-kumo-subtle">
                按需勾选内置网段，仅勾选项与下方自定义项会写入 internal_cidrs。
              </p>
            </div>
            <div className="max-h-96 space-y-4 overflow-y-auto rounded-md border border-kumo-line bg-kumo-elevated/50 p-3">
              {INTERNAL_CIDR_GROUPS.map((group) => (
                <div key={group.title} className="space-y-1.5">
                  <div className="text-xs font-medium text-kumo-subtle">{group.title}</div>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {group.items.map((item) => {
                      const checked = selectedPresetCidrs.includes(item.cidr);
                      return (
                        <label
                          key={item.cidr}
                          className={`flex cursor-pointer select-none items-start gap-2.5 rounded-md border px-2.5 py-2 text-xs transition-colors ${
                            checked
                              ? "border-kumo-line bg-kumo-base"
                              : "border-transparent hover:bg-kumo-base"
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => togglePresetCidr(item.cidr, e.target.checked)}
                            className="mt-0.5 h-4 w-4 shrink-0 rounded border-kumo-line"
                          />
                          <span className="min-w-0">
                            <span className="block break-all font-mono font-medium">{item.cidr}</span>
                            <span className="mt-0.5 block leading-snug text-kumo-subtle">{item.desc}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div>
              <label htmlFor="custom-internal-cidrs" className="block text-xs font-medium mb-1">
                自定义补充内网 CIDR（每行一个，默认留空）
              </label>
              <textarea
                id="custom-internal-cidrs"
                rows={2}
                value={customInternalCidrs}
                onChange={(e) => setCustomInternalCidrs(e.target.value)}
                className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
                placeholder="默认留空；如需补充自定义私有网段可每行填写一个 CIDR"
                spellCheck={false}
              />
            </div>
          </div>

          <div className="space-y-2">
            <div>
              <label htmlFor="trusted-proxies" className="block text-xs font-medium">
                可信前置代理 CIDR（允许传递 CF-Connecting-IP / X-Real-IP）
              </label>
              <p className="mt-1 text-xs text-kumo-subtle">
                用于识别本机 Nginx、Docker 网桥、cloudflared 等上游网关，决定是否采信其转发的客户端 IP 请求头。
              </p>
            </div>
            <textarea
              id="trusted-proxies"
              rows={4}
              value={trustedProxies}
              onChange={(e) => setTrustedProxies(e.target.value)}
              className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
              placeholder="每行一个反代或回源节点 CIDR，默认留空"
              spellCheck={false}
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="上游出站代理（可选 HTTP / SOCKS5）"
              value={upstreamProxy}
              onChange={(e) => setUpstreamProxy(e.target.value)}
              placeholder="例如 socks5://127.0.0.1:1080"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <Input
              label="Registry Token 缓存有效期"
              value={tokenTTL}
              onChange={(e) => setTokenTTL(e.target.value)}
              placeholder="4m"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <Input
              label="Docker Hub 账号（可选，提高拉取配额）"
              value={dockerUser}
              onChange={(e) => setDockerUser(e.target.value)}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <Input
              label="Docker Hub Token / 密码（留空或 ******** 保持不变）"
              type="password"
              value={dockerPass}
              onChange={(e) => setDockerPass(e.target.value)}
              autoComplete="new-password"
            />
          </div>
        </Surface>
      </div>

      {/* 4. Concurrent Connection Limits & HTTP Rate Limit */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold">连接数限制与请求频次控制</h3>
            <p className="text-xs text-kumo-subtle">按 IPv4 /32 · IPv6 /64 统计请求速率。</p>
          </div>
          <div className="flex flex-wrap gap-6">
            <Switch label="启用连接数限制" checked={connEnabled} onCheckedChange={setConnEnabled} />
            <Switch label="启用请求频次限制" checked={rateEnabled} onCheckedChange={setRateEnabled} />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Input
            label="总最大并发连接数 (0=不限)"
            value={maxTotalConns}
            onChange={(e) => setMaxTotalConns(e.target.value)}
            inputMode="numeric"
          />
          <Input
            label="单 IP 最大并发连接数 (0=不限)"
            value={maxPerIPConns}
            onChange={(e) => setMaxPerIPConns(e.target.value)}
            inputMode="numeric"
          />
          <Input
            label="平均速率 (Requests / sec)"
            value={rps}
            onChange={(e) => setRps(e.target.value)}
            inputMode="decimal"
          />
          <Input
            label="突发容量 (Burst)"
            value={burst}
            onChange={(e) => setBurst(e.target.value)}
            inputMode="numeric"
          />
        </div>

        <div>
          <label htmlFor="exempt-cidrs" className="block text-xs font-medium mb-1">
            免限制 CIDR（适用于连接数、下载速率与频次限流，每行一个 IP 或网段）
          </label>
          <textarea
            id="exempt-cidrs"
            rows={2}
            value={exemptCidrs}
            onChange={(e) => setExemptCidrs(e.target.value)}
            className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
            placeholder="默认留空；如需对指定网段免限流可每行填写一个 CIDR"
            spellCheck={false}
          />
        </div>
      </Surface>

      {/* 5. Download Bandwidth Limits */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold">下载速率限制（带宽节流）</h3>
            <p className="text-xs text-kumo-subtle">单位 KB/s，0 为不限。</p>
          </div>
          <Switch label="启用下载限速" checked={dlEnabled} onCheckedChange={setDlEnabled} />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Input
              label="全局总下载速率 (KB/s，0 为不限)"
              value={globalKBps}
              onChange={(e) => setGlobalKBps(e.target.value)}
              inputMode="numeric"
            />
            <div className="mt-1 font-mono text-xs text-kumo-subtle">{formatKBpsHint(globalKBps)}</div>
          </div>
          <div>
            <Input
              label="单 IP 下载速率 (KB/s，0 为不限)"
              value={perIPKBps}
              onChange={(e) => setPerIPKBps(e.target.value)}
              inputMode="numeric"
            />
            <div className="mt-1 font-mono text-xs text-kumo-subtle">{formatKBpsHint(perIPKBps)}</div>
          </div>
        </div>
      </Surface>

      {/* 6. IP CIDR ACL */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-4">
        <div>
          <h3 className="text-base font-semibold">代理流量 IP / CIDR 黑白名单</h3>
          <p className="text-xs text-kumo-subtle">
            仅过滤代理域名请求来源 IP，不影响控制台访问；在接入限制之前独立执行，与上方「内网网段定义」相互独立（内网 CIDR 只用于通道归类，不会放行或拦截请求）。
          </p>
        </div>
        <div className="max-w-md">
          <Select
            label="IP 访问控制模式"
            hideLabel={false}
            value={ipMode}
            onValueChange={(v) => {
              if (v === "disabled" || v === "allowlist" || v === "blocklist") setIpMode(v);
            }}
          >
            <Select.Option value="disabled">未设置（不启用 IP 过滤）</Select.Option>
            <Select.Option value="allowlist">白名单模式（仅放行命中 CIDR）</Select.Option>
            <Select.Option value="blocklist">黑名单模式（默认允许，拒绝命中项）</Select.Option>
          </Select>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="allow-cidrs" className="block text-xs font-medium mb-1">
              Allowlist CIDRs（每行一个，支持 IPv4 / IPv6）
            </label>
            <textarea
              id="allow-cidrs"
              rows={4}
              value={allowCidrs}
              onChange={(e) => setAllowCidrs(e.target.value)}
              className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
              placeholder="默认留空；启用白名单模式后每行填写一个允许的 CIDR"
              spellCheck={false}
            />
          </div>
          <div>
            <label htmlFor="block-cidrs" className="block text-xs font-medium mb-1">
              Blocklist CIDRs（每行一个）
            </label>
            <textarea
              id="block-cidrs"
              rows={4}
              value={blockCidrs}
              onChange={(e) => setBlockCidrs(e.target.value)}
              className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
              placeholder="默认留空；启用黑名单模式后每行填写一个封禁的 CIDR"
              spellCheck={false}
            />
          </div>
        </div>
      </Surface>

      {/* 7. Repo ACL */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-4">
        <h3 className="text-base font-semibold">仓库 / 命名空间通配符黑白名单</h3>
        <div className="max-w-md">
          <Select
            label="仓库过滤模式"
            hideLabel={false}
            value={repoMode}
            onValueChange={(v) => {
              if (v === "disabled" || v === "allowlist" || v === "blocklist") setRepoMode(v);
            }}
          >
            <Select.Option value="disabled">停用仓库过滤</Select.Option>
            <Select.Option value="allowlist">白名单模式（仅放行匹配仓库）</Select.Option>
            <Select.Option value="blocklist">黑名单模式（拦截匹配仓库）</Select.Option>
          </Select>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="allow-patterns" className="block text-xs font-medium mb-1">
              允许仓库通配符（如 library/*, my-org/*, Qwen/*）
            </label>
            <textarea
              id="allow-patterns"
              rows={3}
              value={allowPatterns}
              onChange={(e) => setAllowPatterns(e.target.value)}
              className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
              spellCheck={false}
            />
          </div>
          <div>
            <label htmlFor="block-patterns" className="block text-xs font-medium mb-1">
              禁止仓库通配符
            </label>
            <textarea
              id="block-patterns"
              rows={3}
              value={blockPatterns}
              onChange={(e) => setBlockPatterns(e.target.value)}
              className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-2.5 font-mono text-xs"
              spellCheck={false}
            />
          </div>
        </div>
      </Surface>

      {/* 8. Cloudflare Access & Turnstile Project Settings */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold">Cloudflare Zero Trust 与 Turnstile</h3>
            <p className="text-xs text-kumo-subtle">
              可在此直接配置并热保存；环境变量 <code className="font-mono">PROXIHUB_TURNSTILE_SITE_KEY</code> /{" "}
              <code className="font-mono">PROXIHUB_TURNSTILE_SECRET_KEY</code> 仍可用于启动覆盖。
            </p>
          </div>
          <Badge variant={turnstileActive ? "primary" : "outline"}>
            Turnstile: {turnstileActive ? "已启用" : "未启用"}
          </Badge>
        </div>

        <div className="space-y-4">
          <Switch label="启用 Cloudflare Access 认证联动" checked={cfEnabled} onCheckedChange={setCfEnabled} />

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Cloudflare Access Team Domain（启用时必填）"
              value={cfTeamDomain}
              onChange={(e) => setCfTeamDomain(e.target.value)}
              placeholder="myteam.cloudflareaccess.com"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <Input
              label="Application Audience (AUD) Tag（启用时必填）"
              value={cfAUD}
              onChange={(e) => setCfAUD(e.target.value)}
              placeholder="64 位 hex AUD 标识"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
        </div>

        <div className="space-y-4 border-t border-kumo-line pt-4">
          <Switch
            label="启用 Cloudflare Turnstile 登录人机验证"
            checked={turnstileEnabled}
            onCheckedChange={setTurnstileEnabled}
          />

          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label="Turnstile Site Key"
              value={turnstileSiteKey}
              onChange={(e) => setTurnstileSiteKey(e.target.value)}
              placeholder="例如 0x4AAAAAAA..."
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={!turnstileEnabled}
            />
            <Input
              label="Turnstile Secret Key"
              type="password"
              value={turnstileSecretKey}
              onChange={(e) => setTurnstileSecretKey(e.target.value)}
              placeholder={hasExistingTurnstileSecret ? "********（留空保持不变）" : "填写 Turnstile Secret Key"}
              autoComplete="new-password"
              disabled={!turnstileEnabled}
            />
          </div>
        </div>
      </Surface>

      {/* 9. Settings Export, Full System Backup & Restore */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-4">
        <div>
          <h3 className="text-base font-semibold">设置导出与系统备份恢复</h3>
          <p className="text-xs text-kumo-subtle">基于已保存配置生成；表单改动需先保存。</p>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-md border border-kumo-line bg-kumo-elevated/50 p-4 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-sm font-semibold">导出面板所有设置（脱敏）</h4>
                <Badge variant="outline">不含密码与私钥</Badge>
              </div>
              <p className="mt-1 text-xs text-kumo-subtle">
                含全部参数与域名绑定；密码哈希、2FA/Passkey 私钥及外部 Token 已脱敏。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={exportBusy}
                onClick={() => void handleExportAction("settings", "yaml", false)}
              >
                导出设置 (.yaml)
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={exportBusy}
                onClick={() => void handleExportAction("settings", "json", false)}
              >
                导出设置 (.json)
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={exportBusy}
                onClick={() => void handleExportAction("settings", "yaml", true)}
              >
                在线查看 / 复制
              </Button>
            </div>
          </div>

          <div className="rounded-md border border-kumo-line bg-kumo-elevated/50 p-4 flex flex-col justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <h4 className="text-sm font-semibold">系统完整备份与恢复</h4>
                <Badge variant="primary">等价 config.yaml</Badge>
              </div>
              <p className="mt-1 text-xs text-kumo-subtle">
                包含完整配置、管理员密码哈希、2FA 密钥、Passkey 凭据与密钥，请妥善保管。
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={exportBusy}
                onClick={() => void handleExportAction("backup", "yaml", false)}
              >
                下载完整备份 (.yaml)
              </Button>
              <input
                ref={restoreFileRef}
                type="file"
                accept=".yaml,.yml,.json,text/yaml,application/json"
                className="hidden"
                onChange={handleRestoreFilePicked}
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={restoreBusy}
                onClick={() => restoreFileRef.current?.click()}
              >
                选择备份文件恢复
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={restoreBusy}
                onClick={() => {
                  setRestoreError("");
                  setRestoreOpen(true);
                }}
              >
                粘贴导入恢复
              </Button>
            </div>
          </div>
        </div>
      </Surface>

      {/* Bottom Save Bar */}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={saving}>
          {saving ? "保存中..." : "保存项目与安全设置"}
        </Button>
      </div>
    </form>

    {/* Settings Preview Dialog */}
    <Dialog.Root open={previewOpen} onOpenChange={setPreviewOpen}>
      <Dialog className="p-6 max-w-2xl max-h-[90dvh] overflow-y-auto">
        <Dialog.Title>{previewTitle || "配置导出预览"}</Dialog.Title>
        <Dialog.Description>
          文件名：<code className="font-mono">{previewFilename}</code>（敏感密钥与密码哈希已脱敏）。
        </Dialog.Description>
        <pre className="mt-4 max-h-96 overflow-auto rounded-md border border-kumo-line bg-kumo-elevated p-3 font-mono text-xs leading-relaxed text-kumo-default">
          {previewContent}
        </pre>
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => setPreviewOpen(false)}>
            关闭
          </Button>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              void copyPlainText(previewContent).then((ok) => {
                if (ok) {
                  setPreviewCopied(true);
                  window.setTimeout(() => setPreviewCopied(false), 2000);
                }
              });
            }}
          >
            {previewCopied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
            <span>{previewCopied ? "已复制" : "复制全部内容"}</span>
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => triggerTextDownload(previewFilename, previewContent, "application/yaml;charset=utf-8")}
          >
            下载文件
          </Button>
        </div>
      </Dialog>
    </Dialog.Root>

    {/* Restore Backup Dialog */}
    <Dialog.Root open={restoreOpen} onOpenChange={setRestoreOpen}>
      <Dialog className="p-6 max-w-2xl max-h-[90dvh] overflow-y-auto">
        <Dialog.Title>从备份恢复系统配置</Dialog.Title>
        <Dialog.Description>
          支持导入完整系统备份（YAML）或脱敏设置导出文件（YAML / JSON）。校验通过后将立即覆盖运行配置并原子写回磁盘。
        </Dialog.Description>

        <div className="mt-4 space-y-4">
          <Banner variant="default" title="恢复说明">
            若导入文件包含脱敏账号或 <code className="font-mono">********</code> 密钥占位符，系统会自动保留当前管理员账号、2FA/Passkey 与原有密钥，防止误锁控制台；完整备份则会全量还原账号与凭据。
          </Banner>

          {restoreError && (
            <ErrorBanner title="恢复校验失败" message={restoreError} onDismiss={() => setRestoreError("")} />
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-kumo-subtle">
              {restoreFilename ? `已载入文件：${restoreFilename}` : "可粘贴 YAML / JSON 内容，或重新选择本地备份文件"}
            </span>
            <Button type="button" variant="secondary" size="sm" onClick={() => restoreFileRef.current?.click()}>
              选择本地文件...
            </Button>
          </div>

          <textarea
            rows={10}
            value={restoreContent}
            onChange={(e) => setRestoreContent(e.target.value)}
            placeholder="在此粘贴 config.yaml / proxihub-backup-*.yaml / proxihub-settings-*.json 内容..."
            className="w-full rounded-md border border-kumo-line bg-kumo-elevated p-3 font-mono text-xs"
            spellCheck={false}
          />

          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setRestoreOpen(false)}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={restoreBusy || !restoreContent.trim()}
              onClick={() => void handleConfirmRestore()}
            >
              {restoreBusy ? "恢复并校验中..." : "确认恢复并热生效"}
            </Button>
          </div>
        </div>
      </Dialog>
    </Dialog.Root>
    </>
  );
}
