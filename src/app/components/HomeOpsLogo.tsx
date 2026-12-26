import Image from 'next/image';

import styles from '@/app/components/homeops-logo.module.css';

interface HomeOpsLogoProps {
  size?: number;
  markOnly?: boolean;
}

/** 侧栏与登录页共用的 HomeOps 标识。 */
export default function HomeOpsLogo({ size = 28, markOnly = false }: HomeOpsLogoProps) {
  return (
    <span className={styles.logo} style={{ fontSize: size }}>
      <Image src="/icon.svg" width={size} height={size} alt={markOnly ? 'HomeOps' : ''} unoptimized loading="eager" />
      {!markOnly && <strong>Home<span>Ops</span></strong>}
    </span>
  );
}
