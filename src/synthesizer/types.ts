import {
    type BasicMIDI,
    type ChannelMIDIParameter,
    type ChannelSystemParameter,
    type GlobalMIDIParameter,
    type GlobalSystemParameter,
    type MIDIController,
    type RMIDIWriteOptions,
    type SFeWriteOptions,
    type SoundBankWriteOptions,
    type SoundFont2WriteOptions,
    type SynthesizerEvent as CoreSynthesizerEvent,
    type SynthesizerSnapshot,
    type SynthMethodOptions
} from "spessasynth_core";
import type {
    SequencerMessage,
    SequencerOptions,
    SequencerReturnMessage
} from "../sequencer/types";
import type {
    RenderedAudioWorkerChunks,
    WorkerRenderAudioOptions
} from "./worker/render_audio_worker";
import type { SynthCoreConfig } from "./basic/types";

export * from "./basic/types";

/**
 * An extension of `spessasynth_core`'s {@link SynthesizerSnapshot}.
 *
 * @group Synthesizer.Basic
 */
export interface LibSynthesizerSnapshot extends SynthesizerSnapshot {
    /**
     * Optional convolver impulse response stored on the main thread.
     */
    convolverImpulseResponse?: AudioBuffer;
}

/**
 * Options for rendering the audio using {@link WorkletSynthesizer}.
 *
 * @group Synthesizer.Worklet
 */
export interface OfflineRenderWorkletData<T extends SynthesizerSnapshot> {
    /**
     * The MIDI sequence to render.
     */
    midiSequence: BasicMIDI;
    /**
     * Optional, the snapshot to apply before starting the render.
     *
     * > **Warning**
     * >
     * > {@link GlobalSystemParameter}s and {@link ChannelSystemParameter}s will be replaced with the snapshot's ones.
     */
    snapshot?: T;
    /**
     * The number of times to loop the song.
     */
    loopCount: number;

    /**
     * The list of sound banks to render this file with.
     */
    soundBankList: {
        /**
         * The bank MSB offset for this sound bank.
         */
        bankOffset: number;
        /**
         * The binary representation of the sound bank file.
         */
        soundBankBuffer: ArrayBuffer;
    }[];

    /**
     * The options to pass to the playback sequencer.
     */
    sequencerOptions?: Partial<SequencerOptions>;
}

export interface WorkletSBKManagerData {
    addSoundBank: {
        soundBankBuffer: ArrayBuffer;
        id: string;
        bankOffset: number;
    };
    // ID<string>
    deleteSoundBank: string;
    // NewOrder<string[]> // where string is the id
    rearrangeSoundBanks: string[];
}

/**
 * A message sent from the main thread {@link BasicSynthesizer} to the {@link BasicSynthesizerCore}.
 *
 * > **Tip**
 * >
 * > These messages can be intercepted in the worker before passing them to {@link WorkerSynthesizerCore.handleMessage}.
 * > The message structure is internal and may change between versions.
 *
 * @group Synthesizer.Worker
 */
export type BasicSynthesizerMessage = {
    [K in keyof BasicSynthesizerMessageData]: {
        channelNumber: number;
        type: K;
        data: BasicSynthesizerMessageData[K];
    };
}[keyof BasicSynthesizerMessageData];

/**
 * Configuration for writing a sound bank in a {@link WorkerSynthesizer}.
 *
 * @group Synthesizer.Worker
 */
export interface WorkerBankWriteOptions {
    /**
     * Trim the sound bank to only include samples used in the current MIDI file.
     */
    trim: boolean;

    /**
     * Which sequencer to grab the MIDI from if trimming. Defaults to the first one (0).
     */
    sequencerID: number;

    /**
     * The sound bank ID in the sound bank manager to write.
     */
    bankID: string;

    /**
     * If the embedded sound bank should be written instead if it exists.
     */
    writeEmbeddedSoundBank: boolean;
}

/**
 * Configuration for writing the DLS file.
 *
 * @group Synthesizer.Worker
 */
export type WorkerDLSWriteOptions = Omit<
    SoundBankWriteOptions,
    "progressFunction"
> &
    WorkerBankWriteOptions;

/**
 * Configuration for writing the SFe file.
 *
 * @group Synthesizer.Worker
 */
export type WorkerSFeWriteOptions = Omit<SFeWriteOptions, "progressFunction"> &
    WorkerBankWriteOptions & {
        /**
         * If the samples should be changed. The values are:
         * - `keep` - keep samples as-is. SFe files keep the container of each sample (WAV, Ogg Vorbis). Only WAV data in a format SFe doesn't list but core can play changes: A-law becomes 16-bit, and 32-bit integers and 64-bit floats become 32-bit floats.
         * - `compress` - compress the samples with your compression function provided to the {@link WorkerSynthesizerCore} into Ogg Vorbis.
         * - `decompress` - decode the compressed samples, which are then written as 32-bit floats.
         * Samples that are not compressed and samples that can't be decoded are left as they are.
         * Defaults to `keep`.
         */
        compressionAction: "keep" | "compress" | "decompress";

        /**
         * The compression quality to call your provided {@link WorkerSampleEncodingFunction} with, if compressing.
         */
        compressionQuality: number;
    };

/**
 * Configuration for writing the SF2 file.
 *
 * @group Synthesizer.Worker
 */
export type WorkerSoundFont2WriteOptions = Omit<
    SoundFont2WriteOptions,
    "progressFunction"
> &
    WorkerBankWriteOptions & {
        /**
         * If the samples should be changed. The values are:
         * - `keep` - write SF3 if any sample is compressed, keeping those samples as they are. Otherwise write SF2.
         * - `compress` - compress the samples with your compression function provided to the {@link WorkerSynthesizerCore} and write SF3.
         * Compressed samples are kept as they are.
         * - `decompress` - write SF2, decoding every sample. Samples that can't be decoded become silent.
         *
         * Uncompressed samples are always written as 16-bit.
         */
        compressionAction: "keep" | "compress" | "decompress";

        /**
         * The compression quality to call your provided {@link WorkerSampleEncodingFunction} with, if compressing.
         */
        compressionQuality: number;
    };

/**
 * A function which compresses samples into Ogg Vorbis for SF3 writing in the {@link WorkerSynthesizer}.
 * The stream must have the same sample rate and length as the audio. A sample that fails to compress stays uncompressed.
 * @param audioData The PCM audio data. It's a copy, so it may be transferred.
 * @param sampleRate The sample rate, in Hertz.
 * @param quality The quality of the encoding.
 * This parameter will have the value passed from {@link WorkerSynthesizer.writeSF2} so it can be ignored if that is not needed.
 * @returns The binary compressed audio data.
 *
 * @group Synthesizer.Worker
 */
export type WorkerSampleEncodingFunction = (
    audioData: Float32Array,
    sampleRate: number,
    quality: number
) => Promise<Uint8Array>;

/**
 * Configuration for writing the RMIDI file.
 *
 * @group Synthesizer.Worker
 */
export type WorkerRMIDIWriteOptions = Omit<RMIDIWriteOptions, "soundBank"> & {
    /**
     * If a snapshot of the current synthesizer instance should be applied to the MIDI file.
     */
    applySnapshot: boolean;
} & (
        | ({
              /**
               * Format to save the sound bank in.
               */
              format: "sf2";
          } & WorkerSoundFont2WriteOptions)
        | ({
              /**
               * Format to save the sound bank in.
               */
              format: "dls";
          } & WorkerDLSWriteOptions)
        | ({
              /**
               * Format to save the sound bank in.
               * SFe keeps everything the bank holds, but only SFe readers can play the embedded bank.
               * It is always written with 32-bit chunk sizes, RMIDI can't hold an RF64 bank.
               */
              format: "sfe";
          } & Omit<WorkerSFeWriteOptions, "rf64">)
    );

interface BasicSynthesizerMessageData {
    // WORKER SPECIFIC
    workerInitialization: SynthCoreConfig;
    renderAudio: {
        sampleRate: number;
        options: WorkerRenderAudioOptions;
    };
    writeSF2: WorkerSoundFont2WriteOptions;
    writeDLS: WorkerDLSWriteOptions;
    writeSFe: WorkerSFeWriteOptions;
    writeRMIDI: WorkerRMIDIWriteOptions;

    // WORKLET SPECIFIC
    startOfflineRender: OfflineRenderWorkletData<SynthesizerSnapshot>;

    // SHARED
    midiMessage: {
        messageData: Uint8Array;
        channelOffset: number;
        options: SynthMethodOptions;
    };
    ccReset: null;
    // Force: (0 false, 1 true) note: if channel is -1 then stop all channels
    stopAll: number;
    addNewChannel: null;
    // Is drums?
    setDrums: boolean;
    lockController: {
        controller: MIDIController;
        isLocked: boolean;
    };
    sequencerSpecific: SequencerMessage;
    requestSynthesizerSnapshot: null;
    requestNewSequencer: null;
    setLogLevel: {
        enableInfo: boolean;
        enableWarning: boolean;
        enableGroup: boolean;
    };

    lockChannelMIDIParameter: {
        [K in keyof ChannelMIDIParameter]: {
            parameter: K;
            isLocked: boolean;
        };
    }[keyof ChannelMIDIParameter];
    setChannelSystemParameter: {
        [K in keyof ChannelSystemParameter]: {
            parameter: K;
            value: ChannelSystemParameter[K];
        };
    }[keyof ChannelSystemParameter];
    lockGlobalMIDIParameter: {
        [K in keyof GlobalMIDIParameter]: {
            parameter: K;
            isLocked: boolean;
        };
    }[keyof GlobalMIDIParameter];
    setGlobalSystemParameter: {
        [K in keyof GlobalSystemParameter]: {
            parameter: K;
            value: GlobalSystemParameter[K];
        };
    }[keyof GlobalSystemParameter];
    soundBankManager: {
        [K in keyof WorkletSBKManagerData]: {
            type: K;
            data: WorkletSBKManagerData[K];
        };
    }[keyof WorkletSBKManagerData];
    destroyWorklet: null;
}

/**
 * All event types which get emitted by {@link BasicSynthesizer}.
 *
 * They can be listened for in {@link SynthEventHandler}.
 * @group Synthesizer.Events
 */
export interface LibSynthesizerEvent extends CoreSynthesizerEvent {
    /**
     * This event is triggered when the loaded sound bank was invalid.
     *
     * The data is the error message from the parser, a JavaScript `Error` object.
     */
    soundBankError: Error;
}
export type LibSynthesizerEventCallback = {
    [K in keyof LibSynthesizerEvent]: {
        type: K;
        data: LibSynthesizerEvent[K];
    };
}[keyof LibSynthesizerEvent];

interface BasicSynthesizerReturnMessageData {
    eventCall: LibSynthesizerEventCallback;
    sequencerReturn: SequencerReturnMessage;
    isFullyInitialized: {
        [K in keyof SynthesizerReturn]: {
            type: K;
            data: SynthesizerReturn[K];
        };
    }[keyof SynthesizerReturn];
    // The operation awaited with this response type has failed
    coreResponseError: {
        type: keyof SynthesizerReturn;
        error: Error;
    };
    // An error related to the sound bank
    soundBankError: Error;
    voiceCountChange: number[];
    renderingProgress: {
        [K in keyof SynthesizerProgress]: {
            type: K;
            data: SynthesizerProgress[K];
        };
    }[keyof SynthesizerProgress];
}

/**
 * A message sent from the {@link BasicSynthesizerCore} back to the main thread {@link BasicSynthesizer}.
 *
 * > **Tip**
 * >
 * > These messages can be intercepted on the main thread before passing them to {@link WorkerSynthesizer.handleWorkerMessage}.
 * > The message structure is internal and may change between versions.
 *
 * @group Synthesizer.Worker
 */
export type BasicSynthesizerReturnMessage = {
    [K in keyof BasicSynthesizerReturnMessageData]: {
        type: K;
        data: BasicSynthesizerReturnMessageData[K];
        currentTime: number;
    };
}[keyof BasicSynthesizerReturnMessageData];

export interface SynthesizerProgress {
    renderAudio: number;
    /**
     * Progress amount (0-1)
     */
    workerSynthWriteFile: number;
}

export interface SynthesizerReturn {
    sf3Decoder: null;
    soundBankManager: null;
    startOfflineRender: null;
    synthesizerSnapshot: SynthesizerSnapshot;
    renderAudio: RenderedAudioWorkerChunks;
    workerSynthWriteFile: {
        /**
         * The binary data of the file.
         */
        binary: ArrayBuffer;
        /**
         * The suggested name of the file.
         */
        fileName: string;
    };
}
