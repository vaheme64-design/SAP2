import { ErpColorTheme } from '../types/theme';

export interface DesignTokenSet {
  colors: {
    canvas: string;
    surface: string;
    subtle: string;
    hover: string;
    selected: string;
    textPrimary: string;
    textSecondary: string;
    textMuted: string;
    brand: string;
    brandHover: string;
    brandBg: string;
    brandBorder: string;
    positive: string;
    positiveBg: string;
    positiveBorder: string;
    warning: string;
    warningBg: string;
    warningBorder: string;
    danger: string;
    dangerBg: string;
    dangerBorder: string;
    borderDefault: string;
    borderSubtle: string;
    borderStrong: string;
    focusRing: string;
  };
  spacing: {
    xs: string;
    sm: string;
    md: string;
    lg: string;
    xl: string;
  };
  radii: {
    sm: string;
    md: string;
    lg: string;
  };
  typeScale: {
    micro: string;
    caption: string;
    body: string;
    subtitle: string;
    title: string;
    kpi: string;
  };
}

const BASE_SPACING = {
  xs: '0.25rem',
  sm: '0.5rem',
  md: '0.75rem',
  lg: '1rem',
  xl: '1.5rem',
};

const BASE_RADII = {
  sm: '0.25rem',
  md: '0.5rem',
  lg: '0.625rem',
};

const BASE_TYPE_SCALE = {
  micro: '0.6875rem', // 11px
  caption: '0.75rem', // 12px
  body: '0.8125rem', // 13px
  subtitle: '0.875rem', // 14px
  title: '1rem', // 16px
  kpi: '1.375rem', // 22px
};

/**
 * Single Source of Truth for all 4 ERP color themes.
 * All text/background pairs satisfy WCAG AA (>= 4.5:1 contrast for body/caption text).
 */
export const ERP_DESIGN_TOKENS: Record<ErpColorTheme, DesignTokenSet> = {
  ERPNEXT_BLUE: {
    colors: {
      canvas: '#f5f6f7',
      surface: '#ffffff',
      subtle: '#f7f8fa',
      hover: '#eff2f5',
      selected: '#e5f1ff',
      textPrimary: '#1d2d3e',
      textSecondary: '#475b70', // 6.8:1 on #fff
      textMuted: '#576b7f', // 5.3:1 on #fff (WCAG AA compliant)
      brand: '#0064d9', // 5.5:1 with white text
      brandHover: '#004fb0',
      brandBg: '#ebf4ff',
      brandBorder: '#b3d4ff',
      positive: '#137333', // 5.7:1 on #fff
      positiveBg: '#eef8f0',
      positiveBorder: '#a7ddb0',
      warning: '#a64b00', // 5.6:1 on #fff
      warningBg: '#fff5ea',
      warningBorder: '#f5cb9c',
      danger: '#c51616', // 5.6:1 on #fff
      dangerBg: '#ffefef',
      dangerBorder: '#f7baba',
      borderDefault: '#d5dce3',
      borderSubtle: '#e8edf2',
      borderStrong: '#b8c4d0',
      focusRing: '#0064d9',
    },
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    typeScale: BASE_TYPE_SCALE,
  },
  EMERALD_KOSAR: {
    colors: {
      canvas: '#f4f6f5',
      surface: '#ffffff',
      subtle: '#f6f8f7',
      hover: '#edf2f0',
      selected: '#e4f3ec',
      textPrimary: '#1a2e26',
      textSecondary: '#425b50',
      textMuted: '#536d62',
      brand: '#0d7448', // 5.7:1 with white text
      brandHover: '#095c38',
      brandBg: '#e9f7f0',
      brandBorder: '#a8dec3',
      positive: '#137333',
      positiveBg: '#eef8f0',
      positiveBorder: '#a7ddb0',
      warning: '#a64b00',
      warningBg: '#fff5ea',
      warningBorder: '#f5cb9c',
      danger: '#c51616',
      dangerBg: '#ffefef',
      dangerBorder: '#f7baba',
      borderDefault: '#d3ddd8',
      borderSubtle: '#e6ede9',
      borderStrong: '#b4c5bc',
      focusRing: '#0d7448',
    },
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    typeScale: BASE_TYPE_SCALE,
  },
  ODOO_PLUM: {
    colors: {
      canvas: '#f6f5f8',
      surface: '#ffffff',
      subtle: '#f8f7fa',
      hover: '#f0eef4',
      selected: '#efeafd',
      textPrimary: '#241e30',
      textSecondary: '#524963',
      textMuted: '#635975',
      brand: '#6a3fa0', // 6.3:1 with white text
      brandHover: '#542f82',
      brandBg: '#f3edfc',
      brandBorder: '#d3bef2',
      positive: '#137333',
      positiveBg: '#eef8f0',
      positiveBorder: '#a7ddb0',
      warning: '#a64b00',
      warningBg: '#fff5ea',
      warningBorder: '#f5cb9c',
      danger: '#c51616',
      dangerBg: '#ffefef',
      dangerBorder: '#f7baba',
      borderDefault: '#dcd7e4',
      borderSubtle: '#ece8f1',
      borderStrong: '#bfb7cc',
      focusRing: '#6a3fa0',
    },
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    typeScale: BASE_TYPE_SCALE,
  },
  INDUSTRIAL_AMBER: {
    colors: {
      canvas: '#f6f6f4',
      surface: '#ffffff',
      subtle: '#f8f7f4',
      hover: '#f1efe9',
      selected: '#eef3fb',
      textPrimary: '#1f2937',
      textSecondary: '#4b5563',
      textMuted: '#596370',
      brand: '#1e4e8c', // 8.2:1 with white text
      brandHover: '#163b6b',
      brandBg: '#edf3fc',
      brandBorder: '#b9d0ef',
      positive: '#137333',
      positiveBg: '#eef8f0',
      positiveBorder: '#a7ddb0',
      warning: '#9a4700',
      warningBg: '#fff5ea',
      warningBorder: '#f5cb9c',
      danger: '#c51616',
      dangerBg: '#ffefef',
      dangerBorder: '#f7baba',
      borderDefault: '#d8d7d2',
      borderSubtle: '#ebeae6',
      borderStrong: '#bdbbb3',
      focusRing: '#1e4e8c',
    },
    spacing: BASE_SPACING,
    radii: BASE_RADII,
    typeScale: BASE_TYPE_SCALE,
  },
};

export function applyErpThemeTokens(theme: ErpColorTheme = 'ERPNEXT_BLUE'): void {
  if (typeof document === 'undefined') return;
  const set = ERP_DESIGN_TOKENS[theme] || ERP_DESIGN_TOKENS.ERPNEXT_BLUE;
  const root = document.documentElement;
  root.dataset.erpTheme = theme;
  root.style.setProperty('--fiori-bg-canvas', set.colors.canvas);
  root.style.setProperty('--fiori-bg-surface', set.colors.surface);
  root.style.setProperty('--fiori-bg-subtle', set.colors.subtle);
  root.style.setProperty('--fiori-bg-hover', set.colors.hover);
  root.style.setProperty('--fiori-bg-selected', set.colors.selected);
  root.style.setProperty('--fiori-text-primary', set.colors.textPrimary);
  root.style.setProperty('--fiori-text-secondary', set.colors.textSecondary);
  root.style.setProperty('--fiori-text-muted', set.colors.textMuted);
  root.style.setProperty('--fiori-brand', set.colors.brand);
  root.style.setProperty('--fiori-brand-hover', set.colors.brandHover);
  root.style.setProperty('--fiori-brand-bg', set.colors.brandBg);
  root.style.setProperty('--fiori-brand-border', set.colors.brandBorder);
  root.style.setProperty('--fiori-positive', set.colors.positive);
  root.style.setProperty('--fiori-positive-bg', set.colors.positiveBg);
  root.style.setProperty('--fiori-positive-border', set.colors.positiveBorder);
  root.style.setProperty('--fiori-critical', set.colors.warning);
  root.style.setProperty('--fiori-critical-bg', set.colors.warningBg);
  root.style.setProperty('--fiori-critical-border', set.colors.warningBorder);
  root.style.setProperty('--fiori-negative', set.colors.danger);
  root.style.setProperty('--fiori-negative-bg', set.colors.dangerBg);
  root.style.setProperty('--fiori-negative-border', set.colors.dangerBorder);
  root.style.setProperty('--fiori-border-default', set.colors.borderDefault);
  root.style.setProperty('--fiori-border-subtle', set.colors.borderSubtle);
  root.style.setProperty('--fiori-border-strong', set.colors.borderStrong);
  root.style.setProperty('--fiori-border-focus', set.colors.focusRing);
}
