'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronDown, Home, Menu, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react';
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useSyncExternalStore, useState } from 'react';

import HomeOpsLogo from '@/app/components/HomeOpsLogo';
import { useHomeOpsNavigation } from '@/app/components/homeops-navigation';
import styles from '@/app/components/admin-console-shell.module.css';
import ThemeToggle from '@/app/components/ThemeToggle';

import type { ReactNode } from 'react';
import type { MenuItem } from '@/app/components/homeops-navigation';

export interface ConsoleTopTab {
  id?: string;
  label: string;
  href?: string;
  active?: boolean;
  onClick?: () => void;
}

interface AdminConsoleShellProps {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  tabs?: readonly ConsoleTopTab[];
  /** 页面骨架：page 使用 HomeLab 1440px .u5-page；split 使用满高通栏分割工作台；bare 不包内边距。 */
  layout?: 'page' | 'split' | 'bare';
  /** 隐藏页面标题区（用于自带顶栏的全屏大盘，如 NetDash）。 */
  bare?: boolean;
  children: ReactNode;
}

const STORAGE_KEY = 'homeops-console.sidebar-collapsed';
const MOBILE_BREAKPOINT = '(max-width: 880px)';

/** 收起状态的持久化 store（localStorage），供 useSyncExternalStore 读取。 */
let collapseValue: boolean | null = null;
const collapseListeners = new Set<() => void>();

function subscribeCollapse(callback: () => void): () => void {
  collapseListeners.add(callback);
  return () => {
    collapseListeners.delete(callback);
  };
}

function getCollapseSnapshot(): boolean {
  if (collapseValue !== null) return collapseValue;
  if (typeof window === 'undefined') return false;
  try {
    return localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function updateCollapse(next: boolean): void {
  collapseValue = next;
  try {
    localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
  } catch {
    // 隐私模式等场景忽略持久化失败
  }
  collapseListeners.forEach((listener) => listener());
}

const mobileMedia = typeof window !== 'undefined' ? window.matchMedia(MOBILE_BREAKPOINT) : null;

const planDrawerMedia = typeof window !== 'undefined'
  ? window.matchMedia('(display-mode: standalone), (any-pointer: coarse), (max-width: 1024px) and (max-height: 540px)') : null;

function subscribeMobile(callback: () => void): () => void {
  mobileMedia?.addEventListener('change', callback);
  planDrawerMedia?.addEventListener('change', callback);
  return () => {
    mobileMedia?.removeEventListener('change', callback);
    planDrawerMedia?.removeEventListener('change', callback);
  };
}

function getMobileSnapshot(): boolean {
  return mobileMedia?.matches ?? false;
}

function isNavActive(item: MenuItem, pathname: string): boolean {
  const current = pathname.replace(/^\/netdash\/v2/, '/admin/netdash/v2')
    .replace(/^\/admin\/netdash\/v2\/overview$/, '/admin/netdash/v2');
  return (item.tabs ?? [item]).some(({ href }) => {
    const path = href.split('?')[0];
    return current === path || (path !== '/admin/netdash/v2' && path !== '/admin/smart-home' && current.startsWith(path + '/'));
  });
}

const MenuOverlayContext = createContext<boolean | null>(null);

/** 挂在根布局内。切换控制台页面只替换右侧内容，菜单保留滚动位置和折叠状态。 */
export function ConsoleLayout({ children }: { children: ReactNode }) {
  const path = usePathname();
  const consolePage = /^\/(?:admin(?:\/|$)|netdash\/v2(?:\/|$)|ip(?:\/|$)|agent$|servers$)/.test(path);
  if (!consolePage) return children;
  return <ConsoleNavigation>{children}</ConsoleNavigation>;
}

function ConsoleNavigation({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const navigation = useHomeOpsNavigation();
  const [query, setQuery] = useState('');
  const [folded, setFolded] = useState<string[]>([]);
  const menu = useRef<HTMLElement>(null);
  const collapsed = useSyncExternalStore(subscribeCollapse, getCollapseSnapshot, () => false);
  const isFloorplan = pathname === '/admin/smart-home/floorplan';
  const isMobile = useSyncExternalStore(subscribeMobile,
    () => getMobileSnapshot() || (isFloorplan && !!planDrawerMedia?.matches), () => false);
  const [mobileOpen, setMobileOpen] = useState(false);

  // 路由切换后自动关闭移动端抽屉（render 期间调整状态，覆盖前进/后退导航）。
  const [previousPathname, setPreviousPathname] = useState(pathname);
  if (previousPathname !== pathname) {
    setPreviousPathname(pathname);
    setMobileOpen(false);
  }

  // 移动端抽屉打开时锁定背景滚动。
  useEffect(() => {
    if (!mobileOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mobileOpen]);

  // Esc 关闭移动端抽屉。
  useEffect(() => {
    if (!mobileOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape, true);
    return () => window.removeEventListener('keydown', closeOnEscape, true);
  }, [mobileOpen]);

  const effectiveCollapsed = collapsed && !isMobile;
  const search = effectiveCollapsed ? '' : query.trim().toLowerCase();
  const groups = search ? navigation.map(group => ({
    ...group, items: group.items.flatMap(item => {
      const matches = (value: string) => value.toLowerCase().includes(search);
      if ([group.label, item.label].some(matches)) return [item];
      if (!item.tabs) return matches(item.href) ? [item] : [];
      return item.tabs.filter(tab => matches(tab.label) || matches(tab.href))
        .map(tab => ({ ...tab, icon: item.icon }));
    }),
  })).filter(group => group.items.length) : navigation;
  const homeActive = pathname === '/homepage';
  const current = navigation.flatMap(group => group.items).find(item => isNavActive(item, pathname));

  useLayoutEffect(() => {
    const container = menu.current;
    const active = container?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!container || !active) return;
    const offset = active.getBoundingClientRect().top - container.getBoundingClientRect().top;
    if (offset < 0 || offset + active.offsetHeight > container.clientHeight) {
      container.scrollTop += offset - container.clientHeight / 2;
    }
  }, [pathname, navigation, mobileOpen]);

  return (
    <div className={styles.shell} data-plan-drawer={isFloorplan && isMobile}>
      {/* 移动端顶栏：汉堡按钮 + 品牌 */}
      <header className={styles.mobileBar} data-overlay={isFloorplan}>
        <button
          type="button"
          className={styles.iconButton}
          onClick={() => setMobileOpen(true)}
          aria-label="打开菜单"
          aria-expanded={mobileOpen}
        >
          <Menu size={18} aria-hidden="true" />
        </button>
        <Link href="/homepage" className={styles.brand} aria-label="返回首页">
          <HomeOpsLogo size={26} />
          {current && <span className={styles.mobileTitle}>{current.label}</span>}
        </Link>
        <ThemeToggle compact className={styles.mobileThemeToggle} />
      </header>

      {mobileOpen && (
        <button
          type="button"
          className={styles.backdrop}
          onClick={() => setMobileOpen(false)}
          aria-label="关闭菜单"
        />
      )}

      <aside
        inert={isMobile && !mobileOpen}
        className={`${styles.sidebar} ${effectiveCollapsed ? styles.sidebarCollapsed : ''} ${mobileOpen ? styles.sidebarOpen : ''}`}
      >
        <div className={styles.sidebarHead}>
          <Link href="/homepage" className={styles.brand} aria-label="返回首页">
            <HomeOpsLogo />
          </Link>
          <button
            type="button"
            className={`${styles.iconButton} ${styles.collapseButton}`}
            onClick={() => updateCollapse(!collapsed)}
            aria-label={effectiveCollapsed ? '展开菜单' : '收起菜单'}
            title={effectiveCollapsed ? '展开菜单' : '收起菜单'}
          >
            {effectiveCollapsed ? <PanelLeftOpen size={16} aria-hidden="true" /> : <PanelLeftClose size={16} aria-hidden="true" />}
          </button>
          <button
            type="button"
            className={`${styles.iconButton} ${styles.mobileCloseButton}`}
            onClick={() => setMobileOpen(false)}
            aria-label="关闭菜单"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {!effectiveCollapsed && navigation.length > 0 && <label className={`u5-search ${styles.search}`}>
          <Search size={15} aria-hidden="true" />
          <input data-inset-input data-1p-ignore autoComplete="off" type="search" aria-label="搜索菜单" placeholder="搜索菜单" value={query}
            onChange={event => setQuery(event.target.value)} />
        </label>}
        <nav ref={menu} className={styles.nav} aria-label="控制台菜单">
          <Link
            href="/homepage"
            className={`u5-side-item ${styles.navItem} ${styles.homeItem} ${homeActive ? 'active' : ''}`}
            aria-current={homeActive ? 'page' : undefined}
            title={effectiveCollapsed ? '首页' : undefined}
          >
            <Home size={16} aria-hidden="true" />
            <span className={styles.itemLabel}>首页</span>
          </Link>

          {search && !groups.length && <p className={styles.empty}>没有匹配的菜单</p>}
          {groups.map(group => {
            const closed = !effectiveCollapsed && !search && folded.includes(group.id);
            return (
              <div key={group.id} className={styles.group}>
                {effectiveCollapsed ? <div className={styles.separator} /> :
                  <button className={styles.groupLabel} type="button" aria-expanded={!closed}
                    disabled={!!search} onClick={() => setFolded(ids =>
                      ids.includes(group.id) ? ids.filter(id => id !== group.id) : [...ids, group.id])}>
                    <span>{group.label}</span>
                    {!search && <ChevronDown size={14} aria-hidden="true" />}
                  </button>}
                {!closed && group.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = isNavActive(item, pathname);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      prefetch={false}
                      onNavigate={() => { setMobileOpen(false); setQuery(''); }}
                      className={`u5-side-item ${styles.navItem} ${isActive ? 'active' : ''}`}
                      aria-current={isActive ? 'page' : undefined}
                      title={effectiveCollapsed ? item.label : undefined}
                      aria-label={item.label}
                    >
                      <Icon size={14} aria-hidden="true" />
                      <span className={styles.itemLabel}>{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className={styles.sidebarFoot}>
          <div className={styles.liveWrap}>
            <span>界面主题</span>
          </div>
          <ThemeToggle compact={effectiveCollapsed} />
        </div>
      </aside>

      <MenuOverlayContext.Provider value={isMobile && mobileOpen}>
        {children}
      </MenuOverlayContext.Provider>
    </div>
  );
}

export default function AdminConsoleShell({
  eyebrow,
  title,
  description,
  actions,
  tabs,
  layout = 'page',
  bare = false,
  children,
}: AdminConsoleShellProps) {
  const covered = useContext(MenuOverlayContext);
  const resolvedLayout = bare ? 'bare' : layout;
  const bodyClass = resolvedLayout === 'split'
    ? 'u5-split-workspace homeopsTheme'
    : resolvedLayout === 'bare'
      ? `${styles.contentBare} homeopsTheme`
      : 'u5-page homeopsTheme';
  const hasTopTabs = Boolean(tabs && tabs.length > 0);
  const hideMobileHeading = !hasTopTabs && !actions;
  const content = (
    <main inert={Boolean(covered)} className={styles.main}>
      {!bare && (
        <header
          className={`u5-topbar ${styles.heading} ${hideMobileHeading ? 'max-[880px]:hidden!' : ''}`}
          aria-label={eyebrow}
        >
          <div className={`${styles.headingStart} ${!hasTopTabs ? 'max-[880px]:hidden!' : ''}`}>
            {hasTopTabs ? (
              <nav className={styles.topTabs} aria-label={`${title}视图`}>
                {tabs!.map((tab) => {
                  const key = tab.id ?? tab.href ?? tab.label;
                  const cls = `u5-top-tab ${tab.active ? 'on' : ''}`;
                  return tab.href ? (
                    <Link
                      key={key}
                      href={tab.href}
                      prefetch={false}
                      aria-current={tab.active ? 'page' : undefined}
                      className={cls}
                    >
                      {tab.label}
                    </Link>
                  ) : (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={Boolean(tab.active)}
                      onClick={tab.onClick}
                      className={cls}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </nav>
            ) : (
              <h1 className="u5-top-tab on">{title}</h1>
            )}
            {description && <span className={styles.inlineDescription}>{description}</span>}
          </div>
          {actions && <div className={`${styles.actions} ${!hasTopTabs ? 'max-[880px]:ml-auto' : ''}`}>{actions}</div>}
        </header>
      )}
      <div className={bodyClass}>{children}</div>
    </main>
  );
  return covered === null ? <ConsoleNavigation>{content}</ConsoleNavigation> : content;
}
