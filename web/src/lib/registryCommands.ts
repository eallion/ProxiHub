import type { DomainBinding } from "./api";

export interface RegistryCommandItem {
  label: string;
  code: string;
  multiline?: boolean;
  tone?: "default" | "notice";
}

const CANONICAL_EXAMPLE_IMAGES: Record<string, string> = {
  docker: "eallion/proxihub:latest",
  ghcr: "open-webui/open-webui:main",
  nvcr: "nvidia/pytorch:23.10-py3",
  k8s: "pause:3.10",
  quay: "prometheus/prometheus:latest",
  mcr: "dotnet/sdk:8.0",
  ecr: "amazonlinux/amazonlinux:latest",
  gcr: "distroless/static:nonroot",
  "pkg-us": "cloudrun/container/hello:latest",
  ollama: "library/llama3.2:latest",
  glcr: "gitlab-org/gitlab-runner:alpine",
  lscr: "linuxserver/plex:latest",
  elastic: "elasticsearch/elasticsearch:8.17.0",
  cgr: "chainguard/python:latest",
  redhat: "ubi9/ubi:latest",
  suse: "bci/bci-base:latest",
};

function detectRegistryKey(d: DomainBinding | undefined): string {
  if (!d) return "docker";
  const id = d.id.toLowerCase();
  if (id in CANONICAL_EXAMPLE_IMAGES) return id;

  const up = (d.upstream ?? "").toLowerCase();
  if (up.includes("docker.io")) return "docker";
  if (up.includes("ghcr.io")) return "ghcr";
  if (up.includes("nvcr.io")) return "nvcr";
  if (up.includes("registry.k8s.io")) return "k8s";
  if (up.includes("quay.io")) return "quay";
  if (up.includes("mcr.microsoft.com")) return "mcr";
  if (up.includes("public.ecr.aws")) return "ecr";
  if (up.includes("gcr.io")) return "gcr";
  if (up.includes("pkg.dev")) return "pkg-us";
  if (up.includes("ollama.ai")) return "ollama";
  if (up.includes("registry.gitlab.com")) return "glcr";
  if (up.includes("lscr.io")) return "lscr";
  if (up.includes("docker.elastic.co")) return "elastic";
  if (up.includes("cgr.dev")) return "cgr";
  if (up.includes("redhat.com")) return "redhat";
  if (up.includes("suse.com")) return "suse";
  return "custom";
}

function extractUpstreamHost(d: DomainBinding): string {
  const raw = (d.upstream ?? "").trim();
  if (!raw) return "registry-1.docker.io";
  try {
    return new URL(raw).host.toLowerCase();
  } catch {
    return raw.replace(/^https?:\/\//i, "").split("/")[0]?.toLowerCase() || "registry-1.docker.io";
  }
}

export function defaultExampleImage(d: DomainBinding | undefined): string {
  const key = detectRegistryKey(d);
  return CANONICAL_EXAMPLE_IMAGES[key] ?? "library/nginx:latest";
}

export function normalizeRegistryPullPath(rawInput: string, domain: DomainBinding): string {
  let ref = rawInput.trim().replace(/^https?:\/\//, "").replace(/^\/+/, "");
  if (!ref) {
    ref = defaultExampleImage(domain);
  }
  const upstreamHost = extractUpstreamHost(domain);
  const prefixes = [upstreamHost, "docker.io", "registry-1.docker.io", domain.domain.toLowerCase()].filter(Boolean);
  for (const hostPrefix of prefixes) {
    if (ref.toLowerCase().startsWith(hostPrefix + "/")) {
      ref = ref.slice(hostPrefix.length + 1);
      break;
    }
  }
  return ref || defaultExampleImage(domain);
}

export function buildRegistryCommands(domain: DomainBinding, rawInput: string): RegistryCommandItem[] {
  const key = detectRegistryKey(domain);
  const cleanPath = normalizeRegistryPullPath(rawInput, domain);
  const proxyDomain = domain.domain;
  const upstreamHost = extractUpstreamHost(domain);
  const proxiedRef = `${proxyDomain}/${cleanPath}`;

  if (key === "k8s") {
    const officialRef = `registry.k8s.io/${cleanPath}`;
    return [
      {
        label: "kubeadm 拉取镜像",
        code: `kubeadm config images pull --image-repository=${proxyDomain}`,
      },
      {
        label: "kubeadm 初始化集群",
        code: `kubeadm init --image-repository=${proxyDomain}`,
      },
      {
        label: "containerd (ctr) 拉取镜像",
        code: `sudo ctr -n=k8s.io images pull ${proxiedRef}`,
      },
      {
        label: "containerd (ctr) retag 到 k8s.io 命名空间",
        code: `sudo ctr -n=k8s.io images tag ${proxiedRef} ${officialRef}`,
      },
      {
        label: "crictl 直接拉取",
        code: `sudo crictl pull ${proxiedRef}`,
      },
      {
        label: "docker pull",
        code: `docker pull ${proxiedRef}`,
      },
      {
        label: "docker tag 还原为 k8s.io 官方镜像名",
        code: `docker tag ${proxiedRef} ${officialRef}`,
      },
      {
        label: "docker rmi 清理代理标签",
        code: `docker rmi ${proxiedRef}`,
      },
    ];
  }

  if (key === "ollama") {
    const fullOllamaPath = cleanPath.includes("/") ? cleanPath : `library/${cleanPath}`;
    const ollamaProxied = `${proxyDomain}/${fullOllamaPath}`;
    const shortName = fullOllamaPath.startsWith("library/") ? fullOllamaPath.slice("library/".length) : fullOllamaPath;
    return [
      {
        label: "ollama pull 拉取模型",
        code: `ollama pull ${ollamaProxied}`,
      },
      {
        label: "ollama cp 重命名为本地模型名",
        code: `ollama cp ${ollamaProxied} ${shortName}`,
      },
      {
        label: "ollama rm 清理代理模型",
        code: `ollama rm ${ollamaProxied}`,
      },
      {
        label: "OCI 原始 Manifest 拉取（Docker）",
        code: `docker pull ${proxiedRef}`,
      },
    ];
  }

  if (key === "docker") {
    const dockerTagTarget = cleanPath.startsWith("library/") ? cleanPath.slice("library/".length) : cleanPath;
    const ctrFullTarget = cleanPath.includes("/") ? cleanPath : `library/${cleanPath}`;
    const mirrorConfig = JSON.stringify({ "registry-mirrors": [`https://${proxyDomain}`] }, null, 2);
    return [
      {
        label: "/etc/docker/daemon.json 全局加速配置",
        code: mirrorConfig,
        multiline: true,
        tone: "notice",
      },
      {
        label: "docker pull",
        code: `docker pull ${proxiedRef}`,
      },
      {
        label: "docker tag 还原本地镜像名",
        code: `docker tag ${proxiedRef} ${dockerTagTarget}`,
      },
      {
        label: "docker rmi 清理代理标签",
        code: `docker rmi ${proxiedRef}`,
      },
      {
        label: "containerd (ctr) 拉取镜像",
        code: `sudo ctr images pull ${proxiedRef}`,
      },
      {
        label: "containerd (ctr) retag 为 docker.io 镜像名",
        code: `sudo ctr images tag ${proxiedRef} docker.io/${ctrFullTarget}`,
      },
    ];
  }

  const officialRef = `${upstreamHost}/${cleanPath}`;
  const cmds: RegistryCommandItem[] = [
    {
      label: "docker pull",
      code: `docker pull ${proxiedRef}`,
    },
    {
      label: `docker tag 还原为 ${upstreamHost}`,
      code: `docker tag ${proxiedRef} ${officialRef}`,
    },
    {
      label: "docker rmi 清理代理标签",
      code: `docker rmi ${proxiedRef}`,
    },
    {
      label: "containerd (ctr) 拉取镜像",
      code: `sudo ctr images pull ${proxiedRef}`,
    },
    {
      label: `containerd (ctr) retag 为 ${upstreamHost}`,
      code: `sudo ctr images tag ${proxiedRef} ${officialRef}`,
    },
  ];

  if (key === "nvcr") {
    cmds.push({
      label: "NVIDIA NGC 认证登录（拉取受限镜像）",
      code: `docker login ${proxyDomain} -u '$oauthtoken'`,
    });
  } else if (key === "lscr" || key === "ghcr" || key === "glcr") {
    cmds.push({
      label: "Docker Compose 镜像引用",
      code: `image: ${proxiedRef}`,
    });
  } else if (key === "custom") {
    cmds.push({
      label: "Podman 拉取",
      code: `podman pull ${proxiedRef}`,
    });
  }

  return cmds;
}

export function buildHuggingFaceCommands(proxyDomain: string, rawModelInput: string): RegistryCommandItem[] {
  const cleanHf = rawModelInput.trim().replace(/^\/+/, "") || "Qwen/Qwen2.5-7B-Instruct";
  return [
    {
      label: "设置 HF_ENDPOINT 环境变量",
      code: `export HF_ENDPOINT="https://${proxyDomain}"`,
    },
    {
      label: "禁用 Xet 直连（走代理下载）",
      code: `export HF_HUB_DISABLE_XET=1`,
    },
    {
      label: "huggingface-cli 下载",
      code: `huggingface-cli download ${cleanHf}`,
    },
    {
      label: "curl 断点续传单文件",
      code: `curl -fL -C - -o config.json "https://${proxyDomain}/${cleanHf}/resolve/main/config.json"`,
    },
    {
      label: "wget 断点续传单文件",
      code: `wget -c -O config.json "https://${proxyDomain}/${cleanHf}/resolve/main/config.json"`,
    },
  ];
}
