export interface PreviewFreezeComparison {
  label: string;
  equal?: boolean;
  missing?: string[];
  sha256?: string;
  leftSha256?: string;
  rightSha256?: string;
}

export function validateFreezeComparisons(comparisons: PreviewFreezeComparison[]): void;
