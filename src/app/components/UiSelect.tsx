'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties, KeyboardEvent } from 'react';

import styles from '@/app/components/ui-primitives.module.css';

export interface UiSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface UiSelectProps {
  value: string;
  options: UiSelectOption[];
  onChange: (value: string) => void;
  ariaLabel: string;
  /** value 没有命中任何选项时显示的占位文案。 */
  placeholder?: string;
  disabled?: boolean;
  /** 紧凑尺寸，用于卡片内的行内操作。 */
  compact?: boolean;
  /** 虚线描边，用于「加入…」这类待补充的入口。 */
  dashed?: boolean;
  className?: string;
}

/** 独立浮层避免被卡片切角裁剪；搜索和列表滚动互不影响。 */
export default function UiSelect({ value, options, onChange, ariaLabel, placeholder = '选择…', disabled, compact, dashed, className }: UiSelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState<CSSProperties>({});
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();
  const selected = options.find((option) => option.value === value && !option.disabled);
  const visibleOptions = options.filter((option) => option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const isOpen = open && !disabled;

  const updatePosition = () => {
    if (!rootRef.current) return;
    const rect = rootRef.current.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 10;
    const above = rect.top - 10;
    const openUp = below < 280 && above > below;
    const width = Math.min(Math.max(rect.width, 320), window.innerWidth - 16);
    const theme = getComputedStyle(rootRef.current);
    setPosition({
      fontFamily: theme.fontFamily,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
      width,
      maxHeight: Math.max(0, Math.min(320, openUp ? above : below)),
      ...(openUp ? { bottom: window.innerHeight - rect.top + 2 } : { top: rect.bottom + 2 }),
    });
  };

  const show = () => {
    if (disabled) return;
    updatePosition();
    setQuery('');
    setOpen(true);
  };
  const close = () => { setOpen(false); triggerRef.current?.focus(); };

  useEffect(() => {
    if (!isOpen) return;
    searchRef.current?.focus({ preventScroll: true });
    const contains = (target: EventTarget | null) => target instanceof Node && (rootRef.current?.contains(target) || menuRef.current?.contains(target));
    const onPointerDown = (event: PointerEvent) => { if (!contains(event.target)) setOpen(false); };
    const onFocusIn = (event: FocusEvent) => { if (!contains(event.target)) setOpen(false); };
    const onScroll = (event: Event) => { if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) updatePosition(); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('focusin', onFocusIn);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (!isOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); show(); }
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    if (event.key === 'Tab') { event.preventDefault(); close(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)') ?? [])];
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const next = index < 0 ? (step === 1 ? 0 : items.length - 1) : (index + step + items.length) % items.length;
      items[next].focus({ preventScroll: true });
      items[next].scrollIntoView({ block: 'nearest' });
    }
    if (event.key === 'Enter' && event.target === searchRef.current) {
      event.preventDefault();
      const first = visibleOptions.find((option) => !option.disabled);
      if (first) { onChange(first.value); close(); }
    }
  };

  const classes = [styles.select, compact ? styles.selectCompact : '', dashed ? styles.selectDashed : '', className ?? ''].filter(Boolean).join(' ');
  return <div className={classes} ref={rootRef} onKeyDown={onKeyDown}>
    <button ref={triggerRef} type="button" className={styles.selectTrigger} aria-label={ariaLabel} aria-haspopup="listbox" aria-controls={isOpen ? listId : undefined} aria-expanded={isOpen} disabled={disabled} onClick={() => isOpen ? close() : show()}>
      <span className={selected ? '' : styles.selectPlaceholder}>{selected?.label ?? placeholder}</span>
      <span aria-hidden="true" className={styles.selectCaret}>{isOpen ? '▴' : '▾'}</span>
    </button>
    {isOpen && createPortal(<div ref={menuRef} className={styles.selectMenu} style={position}>
      <input ref={searchRef} className={styles.selectSearch} type="search" aria-label={`搜索${ariaLabel}`} aria-controls={listId} placeholder="搜索选项…" value={query}
        onChange={(event) => { setQuery(event.target.value); if (listRef.current) listRef.current.scrollTop = 0; }} />
      <ul ref={listRef} id={listId} className={styles.selectList} role="listbox" aria-label={ariaLabel}>
        {visibleOptions.map((option) => <li key={option.value} role="presentation">
          <button type="button" role="option" aria-selected={option.value === value} disabled={option.disabled} className={styles.selectOption}
            onClick={() => { onChange(option.value); close(); }}>
            {option.label}
          </button>
        </li>)}
      </ul>
      {visibleOptions.length === 0 && <div role="status" className={styles.selectEmpty}>{options.length === 0 ? '没有可选项' : '没有匹配的选项'}</div>}
    </div>, document.body)}
  </div>;
}
