import { useEffect, useMemo, useState } from "react";
import { Badge, Button, Input, Surface } from "@cloudflare/kumo";
import { Info } from "@phosphor-icons/react";
import { CopyableCode } from "./CopyableCode";
import { IconSelect, type IconSelectOption } from "./IconSelect";
import { ServiceIcon } from "./ServiceIcon";
import type { DomainBinding, OverviewResponse } from "../lib/api";
import {
  buildHuggingFaceCommands,
  buildRegistryCommands,
  defaultExampleImage,
} from "../lib/registryCommands";
import { BUILTIN_UPSTREAMS, getPlatformDisplayName } from "../lib/upstreams";

interface OverviewTabProps {
  overview: OverviewResponse;
  onOpenDomains?: () => void;
}

const CHANNEL_LABEL: Record<string, string> = {
  any: "不限接入方式",
  direct: "公网直连",
  cdn: "公网代理",
  internal: "内网组网",
};

function isExamplePlaceholderDomain(domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/\.+$/, "");
  return clean === "example.com" || clean.endsWith(".example.com");
}

function isBindableDomain(domain: string): boolean {
  const clean = domain.trim();
  return clean !== "" && !isExamplePlaceholderDomain(clean);
}

// Command generator order for Registry / Hugging Face mirrors:
// 1. docker  2. ghcr  3. nvcr  4. remaining registries by popularity  5. huggingface last
function mirrorPriority(d: DomainBinding): number {
  const up = (d.upstream ?? "").toLowerCase();
  const id = d.id.toLowerCase();

  if (id === "docker" || up.includes("docker.io")) return 0;
  if (id === "ghcr" || up.includes("ghcr.io")) return 1;
  if (id === "nvcr" || up.includes("nvcr.io")) return 2;
  if (d.kind === "huggingface" || id === "huggingface" || up.includes("huggingface.co")) return 999;

  if (id === "k8s" || up.includes("registry.k8s.io")) return 3;
  if (id === "quay" || up.includes("quay.io")) return 4;
  if (id === "mcr" || up.includes("mcr.microsoft.com")) return 5;
  if (id === "ecr" || up.includes("public.ecr.aws")) return 6;
  if (id === "gcr" || up.includes("gcr.io")) return 7;
  if (id === "pkg-us" || up.includes("pkg.dev")) return 8;
  if (id === "ollama" || up.includes("ollama.ai")) return 9;
  if (id === "glcr" || up.includes("registry.gitlab.com")) return 10;
  if (id === "lscr" || up.includes("lscr.io")) return 11;
  if (id === "elastic" || up.includes("elastic.co")) return 12;
  if (id === "cgr" || up.includes("cgr.dev")) return 13;
  if (id === "redhat" || up.includes("redhat.com")) return 14;
  if (id === "suse" || up.includes("suse.com")) return 15;

  return 100;
}

function maskClientIP(ip: string): string {
  const trimmed = ip.trim();
  if (!trimmed) return "未知";
  if (trimmed.includes(":")) {
    const parts = trimmed.split(":").filter((_, i) => i < 2);
    return `${parts.join(":") || "*"}:*:*`;
  }
  const octets = trimmed.split(".");
  if (octets.length === 4) {
    return `${octets[0]}.${octets[1]}.*.*`;
  }
  return "***.***.***";
}

export function OverviewTab({ overview, onOpenDomains }: OverviewTabProps) {
  const bindableDomains = useMemo(() => {
    return overview.domains.filter((d) => isBindableDomain(d.domain));
  }, [overview.domains]);

  const allEnabledDomains = useMemo(() => {
    return bindableDomains.filter((d) => d.enabled);
  }, [bindableDomains]);

  const builtinUpstreamIds = useMemo(() => new Set(BUILTIN_UPSTREAMS.map((u) => u.id)), []);
  const enabledDomainsDenominator = useMemo(() => {
    const customEnabledCount = allEnabledDomains.filter((d) => !builtinUpstreamIds.has(d.id)).length;
    return BUILTIN_UPSTREAMS.length + customEnabledCount;
  }, [allEnabledDomains, builtinUpstreamIds]);

  const mirrorDomains = useMemo(() => {
    return allEnabledDomains
      .filter((d) => d.kind !== "github")
      .sort((a, b) => mirrorPriority(a) - mirrorPriority(b));
  }, [allEnabledDomains]);

  const [selectedMirrorId, setSelectedMirrorId] = useState<string>(() => mirrorDomains[0]?.id ?? "");
  const [imageInputs, setImageInputs] = useState<Record<string, string>>({});
  const [hfModel, setHfModel] = useState("Qwen/Qwen2.5-7B-Instruct");
  const [revealIP, setRevealIP] = useState(false);

  useEffect(() => {
    setRevealIP(false);
  }, [overview.client_ip]);

  const selectedMirror: DomainBinding | undefined = useMemo(() => {
    return mirrorDomains.find((d) => d.id === selectedMirrorId) ?? mirrorDomains[0];
  }, [mirrorDomains, selectedMirrorId]);

  const mirrorOptions: IconSelectOption[] = useMemo(() => {
    return mirrorDomains.map((d) => ({
      value: d.id,
      label: getPlatformDisplayName(d),
      sublabel: d.domain,
      icon: <ServiceIcon id={d.id} upstream={d.upstream} kind={d.kind} size={15} />,
    }));
  }, [mirrorDomains]);

  const currentImageInput = selectedMirror
    ? (imageInputs[selectedMirror.id] ?? defaultExampleImage(selectedMirror))
    : "eallion/proxihub:latest";

  const generatedCommands = useMemo(() => {
    if (!selectedMirror) return [];
    if (selectedMirror.kind === "registry") {
      return buildRegistryCommands(selectedMirror, currentImageInput);
    }
    return buildHuggingFaceCommands(selectedMirror.domain, hfModel);
  }, [selectedMirror, currentImageInput, hfModel]);

  const globalAccessLabel = CHANNEL_LABEL[overview.global_access_mode] ?? overview.global_access_mode;
  const ingressLabel = CHANNEL_LABEL[overview.ingress_channel] ?? (overview.ingress_channel || "-");

  return (
    <div className="space-y-6">
      {/* Status Summary Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-4">
          <div className="text-xs text-kumo-subtle">面板接入通道</div>
          <div className="mt-2 flex items-center gap-2">
            <Badge variant="primary">{ingressLabel}</Badge>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs text-kumo-subtle">
            <span>客户端 IP:</span>
            {overview.authenticated ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setRevealIP((prev) => !prev)}
                aria-pressed={revealIP}
                title={revealIP ? "点击隐藏完整客户端 IP" : "点击显示完整客户端 IP"}
                className="h-auto px-1.5 py-0.5 font-mono text-xs"
              >
                {revealIP ? overview.client_ip || "未知" : maskClientIP(overview.client_ip)}
              </Button>
            ) : (
              <span>登录后可见</span>
            )}
          </div>
        </Surface>

        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-kumo-subtle">全局接入</span>
            {overview.authenticated && (
              <button
                type="button"
                onClick={onOpenDomains}
                aria-label={`查看或管理已启用代理域名，当前已启用 ${allEnabledDomains.length}/${enabledDomainsDenominator}`}
                className="text-[11px] font-medium text-kumo-default hover:underline cursor-pointer"
              >
                管理 →
              </button>
            )}
          </div>
          <div className="mt-2 flex items-center gap-2">
            <Badge variant="primary">{globalAccessLabel}</Badge>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-xs text-kumo-subtle">
            <span>已启用的代理域名:</span>
            <span className="tabular-nums text-kumo-default">
              {allEnabledDomains.length}/{enabledDomainsDenominator}
            </span>
          </div>
        </Surface>

        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-4">
          <div className="text-xs text-kumo-subtle">累计代理请求</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{overview.stats.proxy_requests}</div>
          <div className="mt-1 text-xs text-kumo-subtle">
            活跃连接: <span className="font-mono tabular-nums">{overview.stats.active_connections}</span> · 上游错误:{" "}
            <span className="font-mono tabular-nums">{overview.stats.upstream_error}</span>
          </div>
        </Surface>

        <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-4">
          <div className="text-xs text-kumo-subtle">安全拦截与限流</div>
          <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">
            {overview.stats.blocked_acl + overview.stats.rate_limited}
          </div>
          <div className="mt-1 text-xs text-kumo-subtle">
            ACL 拦截 {overview.stats.blocked_acl} · 限流/并发 {overview.stats.rate_limited}
          </div>
        </Surface>
      </div>

      {overview.global_access_mode === "internal" && (
        <div className="notice-surface flex items-start gap-2.5 rounded-lg border p-3.5 text-xs">
          <Info size={16} className="notice-title mt-0.5 shrink-0" aria-hidden="true" />
          <div>
            <div className="notice-title font-medium">当前全局接入方式为「内网组网」</div>
            <div className="mt-1 text-kumo-subtle">
              仅内网 / VPN / 私有组网客户端可访问已启用的代理域名，公网客户端将被拒绝。
            </div>
          </div>
        </div>
      )}

      {/* Full-Width Docker / OCI Registries & Hugging Face Command Generator */}
      <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-5 space-y-5">
        <h2 className="text-base font-semibold">容器镜像与 Hugging Face 加速</h2>

        {mirrorDomains.length === 0 || !selectedMirror ? (
          <div className="rounded-md border border-kumo-line bg-kumo-elevated p-4 text-xs text-kumo-subtle">
            未启用容器镜像或 Hugging Face 域名，请先在「域名绑定」启用对应服务。
          </div>
        ) : (
          <>
            <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <IconSelect
                label="选择镜像 / 模型代理域名"
                value={selectedMirror.id}
                options={mirrorOptions}
                onValueChange={(val) => {
                  if (val) setSelectedMirrorId(val);
                }}
              />

              {selectedMirror.kind === "registry" ? (
                <Input
                  label="镜像路径与标签"
                  value={currentImageInput}
                  onChange={(e) => {
                    const val = e.target.value;
                    setImageInputs((prev) => ({ ...prev, [selectedMirror.id]: val }));
                  }}
                  placeholder={defaultExampleImage(selectedMirror)}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              ) : (
                <Input
                  label="Repo ID"
                  value={hfModel}
                  onChange={(e) => setHfModel(e.target.value)}
                  placeholder="Qwen/Qwen2.5-7B-Instruct"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-kumo-subtle">
              <span>当前代理域名</span>
              <Badge variant="outline" className="font-mono text-xs gap-1.5">
                <ServiceIcon
                  id={selectedMirror.id}
                  upstream={selectedMirror.upstream}
                  kind={selectedMirror.kind}
                  size={13}
                />
                <span>{selectedMirror.domain}</span>
              </Badge>
            </div>

            <div className="space-y-4">
              {generatedCommands.map((cmd) => (
                <CopyableCode
                  key={`${selectedMirror.id}-${cmd.label}`}
                  label={cmd.label}
                  code={cmd.code}
                  multiline={cmd.multiline}
                  tone={cmd.tone}
                />
              ))}
            </div>
          </>
        )}
      </Surface>
    </div>
  );
}
