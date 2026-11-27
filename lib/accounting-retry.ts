export function isAccountingSerializationFailure(error: unknown) {
 if (!error || typeof error !== "object" || !("code" in error)) return false;
 return error.code === "P2034" || (error.code === "P2010" && "meta" in error && (error.meta as {code?:string}|undefined)?.code === "40001");
}

export async function retryAccountingTransaction<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await work(); }
    catch (error) {
      if (attempt >= 2 || !isAccountingSerializationFailure(error)) throw error;
    }
  }
}
