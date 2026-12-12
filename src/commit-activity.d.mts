export interface CommitDay {
  date: string;
  commits: number;
  branchOnly: number;
}

export interface CommitActivity {
  version: 1;
  scannedAt: string;
  repositories: number;
  daily: CommitDay[];
}

export const commitTimezone: string;
export function commitDay(instant: Date | number): string;
export function validateCommitActivity(input: unknown): CommitActivity;
