import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Surface, Tabs } from "@cloudflare/kumo";
import { ArrowsClockwise, ShieldCheck } from "@phosphor-icons/react";
import { AccountTab } from "./components/AccountTab";
import { DomainsTab } from "./components/DomainsTab";
import { ErrorBanner } from "./components/ErrorBanner";
import { GitTab } from "./components/GitTab";
import { LoginView } from "./components/LoginView";
import { OverviewTab } from "./components/OverviewTab";
import { SecurityTab } from "./components/SecurityTab";
import { ThemeToggle } from "./components/ThemeToggle";
import { api, type AuthStatusResponse, type OverviewResponse, type ProxyConfig } from "./lib/api";

const TAB_TITLES: Record<string, string> = {
  overview: "镜像与概览 | ProxiHub",
  git: "Git 加速 | ProxiHub",
  domains: "域名绑定 | ProxiHub",
  security: "项目与安全设置 | ProxiHub",
  account: "账号管理 | ProxiHub",
};

const PUBLIC_TABS = new Set(["overview", "git"]);

export function App() {
  const [activeTab, setActiveTab] = useState("overview");
  const [authStatus, setAuthStatus] = useState<AuthStatusResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [config, setConfig] = useState<ProxyConfig | null>(null);
  const [turnstileActive, setTurnstileActive] = useState(false);
  const [loginOpen, setLoginOpen] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setError("");
    try {
      const status = await api.authStatus();
      setAuthStatus(status);
      if (!status.authenticated) {
        setConfig(null);
        if (!status.public_view) {
          setOverview(null);
          return;
        }
        const ov = await api.overview();
        setOverview(ov);
        return;
      }
      const [ov, cfgRes] = await Promise.all([api.overview(), api.getConfig()]);
      setOverview(ov);
      setConfig(cfgRes.config);
      setTurnstileActive(cfgRes.turnstile_active);
      setLoginOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载控制台状态失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const consoleVisible = Boolean(authStatus?.authenticated || authStatus?.public_view);
    document.title = consoleVisible
      ? (TAB_TITLES[activeTab] ?? "ProxiHub · 综合代理控制台")
      : "登录 | ProxiHub";
  }, [activeTab, authStatus?.authenticated, authStatus?.public_view]);

  async function handleLogout() {
    try {
      await api.logout();
    } finally {
      setOverview(null);
      setConfig(null);
      await loadData();
    }
  }

  if (loading && !authStatus) {
    return (
      <div className="min-h-dvh flex items-center justify-center text-sm text-kumo-subtle">
        正在连接控制台...
      </div>
    );
  }

  const publicView = Boolean(authStatus?.public_view);
  if (!authStatus || (!authStatus.authenticated && !publicView)) {
    return (
      <LoginView
        authStatus={
          authStatus ?? {
            authenticated: false,
            panel_domain: window.location.host,
            public_view: false,
            turnstile_enabled: false,
            cf_access_enabled: false,
          }
        }
        onAuthenticated={loadData}
      />
    );
  }

  if (!authStatus.authenticated && loginOpen) {
    return (
      <LoginView
        authStatus={authStatus}
        onAuthenticated={loadData}
        onBack={() => setLoginOpen(false)}
      />
    );
  }

  const authenticated = authStatus.authenticated;
  const loginRequired = !authenticated && !PUBLIC_TABS.has(activeTab);

  return (
    <div className="min-h-dvh flex flex-col">
      <a
        href="#main-content"
        className="visually-hidden focus-visible:fixed focus-visible:top-3 focus-visible:left-3 focus-visible:z-50 focus-visible:rounded-md focus-visible:bg-kumo-base focus-visible:px-3 focus-visible:py-2 focus-visible:text-xs focus-visible:font-medium focus-visible:shadow-md"
      >
        跳至主要内容
      </a>

      <header className="border-b border-kumo-line bg-kumo-base">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <h1 className="text-base font-semibold tracking-tight">ProxiHub</h1>
            {overview && (
              <Badge variant="outline" className="font-mono text-xs">
                {overview.panel_domain}
              </Badge>
            )}
          </div>

          <div className="flex items-center gap-2">
            {authenticated && overview && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-8 gap-1.5 font-mono text-xs"
                onClick={() => setActiveTab("account")}
                aria-label="进入账号管理"
              >
                <ShieldCheck size={14} aria-hidden="true" />
                <span>{overview.username}</span>
              </Button>
            )}
            {!authenticated && (
              <Button
                type="button"
                variant="primary"
                size="sm"
                className="h-8 gap-1.5"
                onClick={() => setLoginOpen(true)}
              >
                登录
              </Button>
            )}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="h-8 gap-1.5"
              aria-label="刷新控制台状态"
              onClick={() => void loadData()}
            >
              <ArrowsClockwise size={14} aria-hidden="true" />
              <span className="hidden sm:inline">刷新</span>
            </Button>
            {authenticated && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-8 gap-1.5"
                onClick={() => void handleLogout()}
              >
                退出登录
              </Button>
            )}
            <ThemeToggle />
          </div>
        </div>

        <nav aria-label="控制台模块" className="mx-auto max-w-6xl px-4 sm:px-6">
          <Tabs
            value={activeTab}
            onValueChange={(val: string) => setActiveTab(val)}
            variant="underline"
            tabs={[
              { value: "overview", label: "镜像与概览" },
              { value: "git", label: "Git 加速" },
              { value: "domains", label: "域名绑定" },
              { value: "security", label: "项目与安全设置" },
              { value: "account", label: "账号管理" },
            ]}
          />
        </nav>
      </header>

      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6">
        {error && (
          <div className="mb-4">
            <ErrorBanner title="请求失败" message={error} onDismiss={() => setError("")} />
          </div>
        )}

        {!overview ? (
          <div className="text-sm text-kumo-subtle">正在加载配置数据...</div>
        ) : loginRequired ? (
          <Surface className="rounded-lg border border-kumo-line bg-kumo-base p-6 space-y-3">
            <div className="text-sm font-medium">该页面需要登录后查看</div>
            <p className="text-xs text-kumo-subtle">请先登录管理控制台以访问域名绑定、项目与安全设置及账号管理页面。</p>
            <Button type="button" variant="primary" size="sm" onClick={() => setLoginOpen(true)}>
              登录控制台
            </Button>
          </Surface>
        ) : (
          <>
            {activeTab === "overview" && (
              <OverviewTab overview={overview} onOpenDomains={() => setActiveTab("domains")} />
            )}
            {activeTab === "git" && <GitTab overview={overview} />}
            {authenticated && activeTab === "domains" && (
              <DomainsTab
                panelDomain={overview.panel_domain}
                domains={config?.domains ?? overview.domains}
                onChanged={loadData}
              />
            )}
            {authenticated && activeTab === "security" && (
              <SecurityTab
                config={config}
                turnstileActive={turnstileActive}
                onSaved={loadData}
              />
            )}
            {authenticated && activeTab === "account" && (
              <AccountTab
                overview={overview}
                config={config}
                onChanged={loadData}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
}
