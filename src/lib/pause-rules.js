// Every pause as a time window (the current one is open-ended), so history made during a pause stays explained.
export function pauseWindows(state) {
  return state?.active ? [...(state.windows || []), { ...state.active, to: null }] : state?.windows || [];
}
