import type { WorkerSynthesizerCore } from "./worker_synthesizer_core";
import type { WorkerRMIDIWriteOptions } from "../types";
import {
    BasicMIDI,
    type BasicSoundBank,
    snapshotToModification
} from "spessasynth_core";
import {
    writeDLSWorker,
    writeSF2Worker,
    writeSFeWorker
} from "./write_sf_worker";

export async function writeRMIDIWorker(
    this: WorkerSynthesizerCore,
    opts: WorkerRMIDIWriteOptions
) {
    const midi = this.sequencers[opts.sequencerID]?.midiData;
    if (!midi) {
        throw new Error("No MIDI is loaded!");
    }
    let written: { binary: ArrayBuffer; bank: BasicSoundBank };
    switch (opts.format) {
        case "sf2": {
            written = await writeSF2Worker.call(this, opts);
            break;
        }

        case "dls": {
            written = writeDLSWorker.call(this, opts);
            break;
        }

        case "sfe": {
            // RMIDI holds a RIFF chunk, so never RF64
            try {
                written = await writeSFeWorker.call(this, {
                    ...opts,
                    rf64: false
                });
            } catch (error) {
                // The core message tells to enable RF64, which an RMIDI file can't use
                if (!(error as Error).message.includes("4 GB")) throw error;
                throw new Error(
                    "The sound bank is over 4 GB, which an RMIDI file can't store. Write it as a separate SFe file with RF64 instead.",
                    { cause: error }
                );
            }
            break;
        }
    }
    const { binary, bank } = written;

    const mid = BasicMIDI.copyFrom(midi);
    if (opts.applySnapshot)
        mid.modify([snapshotToModification(this.synthesizer.getSnapshot())]);
    return mid.writeRMIDI(binary, {
        soundBank: bank,
        ...opts
    });
}
