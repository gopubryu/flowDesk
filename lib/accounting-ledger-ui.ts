export function formatLedgerAmount(value:unknown){return typeof value==="string"&&/^-?(0|[1-9][0-9]*)$/.test(value)?value.replace(/\B(?=(\d{3})+(?!\d))/g,","):"-";}
