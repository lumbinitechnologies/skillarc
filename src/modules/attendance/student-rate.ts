// The student calculator compares this percentage against 75%. Truncate at
// two decimals so the displayed value cannot round up into a higher band.
export function studentAttendanceRate(attended: number, total: number) {
  return total > 0 ? Math.floor((attended * 10000) / total) / 100 : 0
}
