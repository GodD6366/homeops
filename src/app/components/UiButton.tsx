'use client';

import styles from './ui-primitives.module.css';

import type { ButtonHTMLAttributes } from 'react';

interface UiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** outline：描边主按钮；ghost：无边框弱按钮；danger：红色危险操作。 */
  variant?: 'default' | 'outline' | 'ghost' | 'danger';
  /** 紧凑尺寸，用于卡片内的行内操作。 */
  compact?: boolean;
}

export default function UiButton({ variant = 'default', compact, className, type, ...rest }: UiButtonProps) {
  const classes = [styles.btn, styles[`btn${variant[0].toUpperCase()}${variant.slice(1)}`], compact ? styles.btnCompact : '', className ?? ''].filter(Boolean).join(' ');
  return <button type={type ?? 'button'} className={classes} {...rest} />;
}
