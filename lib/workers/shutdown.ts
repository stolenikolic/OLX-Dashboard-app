/**
 * GitHub "Cancel workflow" šalje SIGTERM/SIGINT. Petlje provjeravaju
 * isShutdownRequested() i staju prije sljedećeg OLX poziva.
 */
let requested = false;

export function isShutdownRequested(): boolean {
  return requested;
}

const FORCE_EXIT_MS = 20_000;

export function installShutdownHandlers(): void {
  const onSignal = (signal: NodeJS.Signals) => {
    if (requested) {
      console.error(`Ponovljen ${signal} — izlazim odmah.`);
      process.exit(130);
    }
    requested = true;
    console.error(
      `Primljen ${signal} — prekidam posao prije sljedećeg koraka.`,
    );
    // Ako petlja ne provjeri signal, ipak stati. Ne čekati kraj runa.
    setTimeout(() => {
      console.error("Prekid nije zatvorio petlju na vrijeme — izlazim.");
      process.exit(130);
    }, FORCE_EXIT_MS).unref();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);
}
