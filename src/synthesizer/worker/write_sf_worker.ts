import type { WorkerSynthesizerCore } from "./worker_synthesizer_core";
import type {
    WorkerBankWriteOptions,
    WorkerDLSWriteOptions,
    WorkerSFeWriteOptions,
    WorkerSoundFont2WriteOptions
} from "../types";
import { AudioFiles, BasicSoundBank, SpessaLog } from "spessasynth_core";

/**
 * Gets the bank to write, trimmed if requested.
 * @param opts The bank write options.
 * @param modifiesSamples If the samples will be modified, the bank is copied so the synthesizer's bank stays intact.
 */
function getBankToWrite(
    this: WorkerSynthesizerCore,
    opts: WorkerBankWriteOptions,
    modifiesSamples: boolean
) {
    const sf = this.getBank(opts);
    if (!modifiesSamples && !opts.trim) return sf;

    const sfCopy = BasicSoundBank.copyFrom(sf);
    if (opts.trim) {
        const midi = this.sequencers[opts.sequencerID]?.midiData;
        if (!midi) {
            throw new Error(
                "Sound bank MIDI trimming is enabled but no MIDI is loaded!"
            );
        }
        sfCopy.trim(midi.getUsedProgramsAndKeys(sfCopy));
    }
    return sfCopy;
}

/**
 * Compresses or decompresses the samples of the bank in place, if requested.
 * A sample that fails stays as it was.
 * @param sf The bank to change, it must be a copy of the synthesizer's bank.
 * @param action What to do with the samples.
 * @param quality The compression quality, if compressing.
 */
async function applySampleAction(
    this: WorkerSynthesizerCore,
    sf: BasicSoundBank,
    action: "keep" | "compress" | "decompress",
    quality: number
) {
    if (action === "keep") return;
    const encode = this.compressionFunction;
    if (action === "compress" && !encode) {
        const e = new Error(
            `Compression enabled but no compression function has been provided to WorkerSynthesizerCore.`
        );
        this.post({
            type: "soundBankError",
            data: e,
            currentTime: this.synthesizer.currentTime
        });
        throw e;
    }
    // One sample at a time, as the encoder usually uses a single WASM instance
    for (const [index, sample] of sf.samples.entries()) {
        try {
            if (action === "decompress") {
                if (AudioFiles.isCompressed(sample.getRawData()))
                    sample.setAudioData(
                        sample.getAudioData(),
                        sample.sampleRate
                    );
            } else if (
                encode &&
                !AudioFiles.isCompressed(sample.getRawData()) &&
                sample.sampleRate > 0
            ) {
                // Compressed samples are kept, and an encoder can't use a rate of 0.
                // The encoder gets a copy, as the copied bank shares its audio with the synthesizer's bank
                sample.setRawData(
                    await encode(
                        sample.getAudioData().slice(),
                        sample.sampleRate,
                        quality
                    ),
                    sample.sampleLength
                );
            }
        } catch (error) {
            SpessaLog.warn(
                `Failed to ${action} sample ${sample.name}: ${error as Error}`
            );
        }
        this.postProgress(
            "workerSynthWriteFile",
            (index + 1) / sf.samples.length
        );
    }
}

export async function writeSF2Worker(
    this: WorkerSynthesizerCore,
    opts: WorkerSoundFont2WriteOptions
) {
    // Only compressing changes the samples, writeSF2 decodes them itself
    const compress = opts.compressionAction === "compress";
    const sf = getBankToWrite.call(this, opts, compress);
    if (compress)
        await applySampleAction.call(
            this,
            sf,
            "compress",
            opts.compressionQuality
        );

    // SF3 keeps compressed samples as they are, SF2 decodes every sample to 16-bit
    const isSF3 =
        compress ||
        (opts.compressionAction === "keep" &&
            sf.samples.some((s) => AudioFiles.isCompressed(s.getRawData())));
    const writeOptions = {
        ...opts,
        progressFunction: (progress: number) => {
            this.postProgress("workerSynthWriteFile", progress);
            return Promise.resolve();
        }
    };
    return {
        binary: isSF3 ? sf.writeSF3(writeOptions) : sf.writeSF2(writeOptions),
        bank: sf,
        extension: isSF3 ? ".sf3" : ".sf2"
    };
}

export function writeDLSWorker(
    this: WorkerSynthesizerCore,
    opts: WorkerDLSWriteOptions
) {
    const sf = getBankToWrite.call(this, opts, false);

    const b = sf.writeDLS({
        ...opts,
        progressFunction: (progress) => {
            this.postProgress("workerSynthWriteFile", progress);
            return Promise.resolve();
        }
    });
    return {
        binary: b,
        bank: sf
    };
}

export async function writeSFeWorker(
    this: WorkerSynthesizerCore,
    opts: WorkerSFeWriteOptions
) {
    const sf = getBankToWrite.call(
        this,
        opts,
        opts.compressionAction !== "keep"
    );
    await applySampleAction.call(
        this,
        sf,
        opts.compressionAction,
        opts.compressionQuality
    );

    const b = sf.writeSFe({
        ...opts,
        progressFunction: (progress) => {
            this.postProgress("workerSynthWriteFile", progress);
            return Promise.resolve();
        }
    });
    return {
        binary: b,
        bank: sf
    };
}
