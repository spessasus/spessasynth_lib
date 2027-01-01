import {
    BasicMIDI,
    MIDIChannel,
    SongLoader,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor,
    SpessaSynthSequencer,
    type SynthesizerEvent
} from "spessasynth_core";
import { MIDIData } from "../../sequencer/midi_data";
import type {
    BasicSynthesizerMessage,
    BasicSynthesizerReturnMessage,
    SynthesizerProgress,
    SynthesizerReturn
} from "../types";
import { ReverbCapture } from "./reverb_passthrough";
import { ALL_CHANNELS_OR_DIFFERENT_ACTION } from "./synth_config";
import type { SynthCoreConfig } from "./types";

export type PostMessageSynthCore = (
    data: BasicSynthesizerReturnMessage[],
    transfer?: Transferable[]
) => unknown;

// Seconds
const SEQUENCER_SYNC_INTERVAL = 1;
// Seconds, about 30 updates per second is enough for visualization
const VOICE_COUNT_SYNC_INTERVAL = 1 / 30;

/**
 * The events that the main thread needs to mirror the synthesizer state.
 * They are sent even if the event system is disabled.
 */
const STATE_SYNC_EVENTS = new Set<keyof SynthesizerEvent>([
    "channelAdded",
    "presetListChange",
    "programChange",
    "globalParamChange",
    "channelParamChange",
    "reset"
]);

/**
 * The interface for the audio processing code that uses `spessasynth_core` and runs on a separate thread.
 * It runs in a Web Worker for {@link WorkerSynthesizer} and in an AudioWorklet for {@link WorkletSynthesizer}.
 *
 * It provides raw access to `spessasynth_core` {@link SpessaSynthProcessor} and {@link SpessaSynthSequencer} instances.
 * @group Synthesizer.Basic
 */
export abstract class BasicSynthesizerCore {
    /**
     * The synthesizer instance.
     * This property allows for direct access to the audio engine.
     */
    public readonly synthesizer: SpessaSynthProcessor;
    /**
     * The array of sequencers to use with the synthesizer.
     * This property allows for direct access to the sequencers and their MIDI data.
     */
    public readonly sequencers = new Array<SpessaSynthSequencer>();

    protected readonly postInternal: PostMessageSynthCore;

    /**
     * How many play messages each sequencer handled, by sequencer ID.
     * Every `songEnded` message carries it, so the main thread can tell a late one from a current one.
     * @internal
     */
    protected readonly playCounts = new Array<number>();

    /**
     * For syncing voice counts, implemented separately in the `process()` method.
     * @internal
     */
    protected readonly voiceCounts = new Array<number>(16).fill(0);

    /**
     * If the events not needed for the state sync should be sent to the main thread.
     * The processor's own event system always stays enabled.
     * @internal
     */
    protected eventsEnabled;

    /**
     * In this mode, the reverb is captured and sent to the main thread for a `ConvolverNode` to process.
     * @internal
     */
    protected readonly convolverMode;

    protected readonly reverbCapture: ReverbCapture | undefined;
    /**
     * Set once the core is destroyed. Messages are ignored from then on.
     * @internal
     */
    protected destroyed = false;
    protected lastSequencerSync = 0;
    protected lastVoiceCountSync = 0;
    /**
     * A message queue for sending many messages in bulk as one.
     * @internal
     */
    protected messageQueue = new Array<BasicSynthesizerReturnMessage>();
    /**
     * The transferable part of the queue.
     * @internal
     */
    protected messageQueueTransferable = new Array<Transferable>();
    /**
     * If the queue is active, all messages will be queued. If not, they will be sent immediately.
     * @internal
     */
    protected messageQueueActive = false;

    protected constructor(
        synthCoreConfig: SynthCoreConfig,
        postMessage: PostMessageSynthCore
    ) {
        this.reverbCapture = synthCoreConfig.convolverMode
            ? new ReverbCapture(synthCoreConfig.sampleRate)
            : undefined;
        this.synthesizer = new SpessaSynthProcessor(
            synthCoreConfig.sampleRate,
            {
                ...synthCoreConfig.processorConfig,
                // The main thread mirrors the synthesizer state from the events, so they are filtered here instead
                eventsEnabled: true,
                initialTime: synthCoreConfig.initialTime,
                gsReverbProcessor: this.reverbCapture?.gsReverb,
                xgReverbBlock: this.reverbCapture?.xgReverb
            }
        );
        this.eventsEnabled =
            synthCoreConfig.processorConfig.eventsEnabled ?? true;
        this.convolverMode = synthCoreConfig.convolverMode;
        this.postInternal = postMessage;

        // Prepare synthesizer connections
        this.synthesizer.onEventCall = (event) => {
            if (event.type === "channelAdded") {
                const l = this.synthesizer.midiChannels.length;
                for (let i = this.voiceCounts.length; i < l; i++)
                    this.voiceCounts.push(0);
            }
            if (!this.eventsEnabled && !STATE_SYNC_EVENTS.has(event.type))
                return;
            this.post({
                type: "eventCall",
                data: event,
                currentTime: this.synthesizer.currentTime
            });
        };
    }

    /**
     * Starts processing an audio block: queues the messages and advances the sequencers.
     * Call before rendering the block.
     */
    protected startBlock() {
        this.messageQueueActive = true;
        for (let id = 0; id < this.sequencers.length; id++) {
            // Loading the next song can throw, and an error here would stop the audio
            try {
                this.sequencers[id].processTick();
            } catch (error) {
                this.handleSequencerError(id, error as Error, true);
            }
        }
    }

    /**
     * Logs a sequencer error and reports it to the main thread as a `midiError`.
     * @param id The ID of the sequencer.
     * @param error The error.
     * @param stop If the sequencer should be paused, for an error while loading a song.
     * The main thread may think it plays, for example after a play message sent right after the load,
     * so it is always told that the song ended.
     */
    protected handleSequencerError(id: number, error: Error, stop: boolean) {
        SpessaLog.warn(error);
        const t = this.synthesizer.currentTime;
        const seq = this.sequencers[id];
        if (stop) seq.pause();
        // The main thread sequencer only stops its clock and drops the song on this message.
        // It comes first so that a midiError listener sees the state after the error
        if (stop) this.postSongEnded(id);
        this.post({
            type: "sequencerReturn",
            data: { type: "midiError", data: error, id },
            currentTime: t
        });
    }

    /**
     * Tells the main thread that a sequencer is not playing anymore.
     * Without a song (for example after a refused embedded bank) or after a refused play, the main thread only stops
     * its clock and does not call the `songEnded` listeners, as they may play the next song.
     * @param id The ID of the sequencer.
     * @param refused If the core refused a play call.
     */
    protected postSongEnded(id: number, refused = false) {
        this.post({
            type: "sequencerReturn",
            data: {
                type: "songEnded",
                data: {
                    playCount: this.playCounts[id],
                    noSong: this.sequencers[id].midiData === undefined,
                    refused,
                    songIndex: this.sequencers[id].songIndex
                },
                id
            },
            currentTime: this.synthesizer.currentTime
        });
    }

    /**
     * Finishes processing an audio block: syncs the sequencers and voice counts, then sends the queued messages.
     * Call after rendering the block.
     */
    protected finishBlock() {
        const t = this.synthesizer.currentTime;
        if (t - this.lastSequencerSync > SEQUENCER_SYNC_INTERVAL) {
            for (let id = 0; id < this.sequencers.length; id++) {
                this.post({
                    type: "sequencerReturn",
                    data: {
                        type: "sync",
                        data: this.sequencers[id].currentTime,
                        id
                    },
                    currentTime: t
                });
            }
            this.lastSequencerSync = t;
        }

        // Update voice count
        // Throttle to avoid posting a message every block
        if (t - this.lastVoiceCountSync >= VOICE_COUNT_SYNC_INTERVAL) {
            this.lastVoiceCountSync = t;
            const c = this.synthesizer.midiChannels;
            const cv = this.voiceCounts;
            let updateChannels = false;
            for (let i = 0; i < c.length; i++) {
                updateChannels ||= c[i].voiceCount !== cv[i];
                cv[i] = c[i].voiceCount;
            }
            if (updateChannels)
                this.post({
                    type: "voiceCountChange",
                    currentTime: t,
                    data: cv
                });
        }

        this.flushMessageQueue();
    }

    protected post(
        data: BasicSynthesizerReturnMessage,
        transfer?: Transferable[]
    ) {
        if (this.messageQueueActive) {
            this.messageQueue.push(data);
            if (transfer) this.messageQueueTransferable.push(...transfer);
        } else {
            this.postInternal([data], transfer);
        }
    }

    protected createNewSequencer() {
        const sequencer = new SpessaSynthSequencer(this.synthesizer);
        const sequencerID = this.sequencers.length;
        this.sequencers.push(sequencer);
        this.playCounts.push(0);

        // Prepare sequencer connections
        // Always sent, the main thread sequencer relies on these to track its state
        sequencer.onEventCall = (e) => {
            if (e.type === "songListChange") {
                const songs = e.data.newSongList;
                const midiDatas = songs.map((s) => {
                    return new MIDIData(s);
                });
                this.post({
                    type: "sequencerReturn",
                    data: {
                        type: e.type,
                        data: {
                            newSongList: midiDatas,
                            shuffledSongIndexes: sequencer.shuffledSongIndexes
                        },
                        id: sequencerID
                    },
                    currentTime: this.synthesizer.currentTime
                });
                return;
            }
            if (e.type === "songEnded") {
                this.postSongEnded(sequencerID);
                return;
            }
            this.post({
                type: "sequencerReturn",
                data: { ...e, id: sequencerID },
                currentTime: this.synthesizer.currentTime
            });
        };
    }

    protected postReady<K extends keyof SynthesizerReturn>(
        type: K,
        data: SynthesizerReturn[K],
        transferable: Transferable[] = []
    ) {
        this.post(
            {
                type: "isFullyInitialized",
                data: {
                    type,
                    data
                } as {
                    [K in keyof SynthesizerReturn]: {
                        type: K;
                        data: SynthesizerReturn[K];
                    };
                }[keyof SynthesizerReturn],
                currentTime: this.synthesizer.currentTime
            },
            transferable
        );
    }

    /**
     * Rejects the main thread promise waiting for the given response type.
     * @param type The response type that will not arrive.
     * @param error The reason of the failure.
     */
    protected postError(type: keyof SynthesizerReturn, error: Error) {
        this.post({
            type: "coreResponseError",
            data: {
                type,
                error
            },
            currentTime: this.synthesizer.currentTime
        });
    }

    protected postProgress<K extends keyof SynthesizerProgress>(
        type: K,
        data: SynthesizerProgress[K]
    ) {
        this.post({
            type: "renderingProgress",
            data: {
                type,
                data
            },
            currentTime: this.synthesizer.currentTime
        });
    }

    protected destroy() {
        this.destroyed = true;
        this.synthesizer.destroy();
        this.sequencers.length = 0;
    }

    protected handleMessage(m: BasicSynthesizerMessage) {
        if (this.destroyed) return;
        // A sequencer seek alone can emit thousands of events!
        // So queue it
        const wasActive = this.messageQueueActive;
        this.messageQueueActive = true;
        try {
            this.processMessage(m);
        } finally {
            if (!wasActive) this.flushMessageQueue();
        }
    }
    private flushMessageQueue() {
        this.messageQueueActive = false;
        if (this.messageQueue.length > 0)
            this.postInternal(this.messageQueue, this.messageQueueTransferable);
        this.messageQueue.length = 0;
        this.messageQueueTransferable.length = 0;
    }

    private processMessage(m: BasicSynthesizerMessage) {
        const channel = m.channelNumber;

        let channelObject: MIDIChannel | undefined;
        if (channel >= 0) {
            channelObject = this.synthesizer.midiChannels[channel];
            if (channelObject === undefined) {
                SpessaLog.warn(
                    `Trying to access channel ${channel} which does not exist... ignoring!`
                );
                return;
            }
        }
        switch (m.type) {
            case "midiMessage": {
                this.synthesizer.processMessage(
                    m.data.messageData,
                    m.data.options
                );
                break;
            }

            case "ccReset": {
                this.synthesizer.reset();
                break;
            }

            case "stopAll": {
                if (channel === ALL_CHANNELS_OR_DIFFERENT_ACTION)
                    this.synthesizer.stopAll(m.data === 1);
                else channelObject?.stopAllNotes(m.data === 1);

                break;
            }

            case "clearEventQueue": {
                this.synthesizer.clearEventQueue();
                break;
            }

            case "addNewChannel": {
                this.synthesizer.createMIDIChannel();
                break;
            }

            case "lockGlobalMIDIParameter": {
                this.synthesizer.lockMIDIParameter(
                    m.data.parameter,
                    m.data.isLocked
                );
                break;
            }

            case "setGlobalSystemParameter": {
                if (m.data.parameter === "eventsEnabled") {
                    // Filtered here, the processor must keep emitting the state sync events
                    this.eventsEnabled = m.data.value;
                    break;
                }
                this.synthesizer.setSystemParameter(
                    m.data.parameter,
                    m.data.value
                );
                break;
            }

            case "lockChannelMIDIParameter": {
                channelObject?.lockMIDIParameter(
                    m.data.parameter,
                    m.data.isLocked
                );
                break;
            }

            case "setChannelSystemParameter": {
                channelObject?.setSystemParameter(
                    m.data.parameter,
                    m.data.value
                );
                break;
            }

            case "setDrums": {
                channelObject?.setDrums(m.data);
                break;
            }

            case "lockController": {
                channelObject?.lockController(
                    m.data.controller,
                    m.data.isLocked
                );
                break;
            }

            case "sequencerSpecific": {
                const seq = this.sequencers[m.data.id];
                if (!seq) {
                    return;
                }
                const seqMsg = m.data;
                switch (seqMsg.type) {
                    case "loadNewSongList": {
                        // A parsing error leaves the playing song untouched
                        let parsed = false;
                        try {
                            const sList = seqMsg.data;
                            const songMap = sList.map((s) =>
                                // Cloned objects don't have methods
                                "duration" in s
                                    ? BasicMIDI.copyFrom(s)
                                    : SongLoader.fromArrayBuffer(
                                          s.binary,
                                          s.fileName
                                      )
                            );
                            parsed = true;
                            seq.loadNewSongList(songMap);
                        } catch (error) {
                            this.handleSequencerError(
                                m.data.id,
                                error as Error,
                                parsed
                            );
                        }
                        break;
                    }

                    case "pause": {
                        seq.pause();
                        break;
                    }

                    case "play": {
                        this.playCounts[m.data.id]++;
                        seq.play();
                        // Core ignores the call without a song (for example after a refused embedded bank)
                        // Or when every song in the list has a duration of 0
                        if (!seq.midiData || seq.paused)
                            this.postSongEnded(m.data.id, true);
                        break;
                    }

                    case "setTime": {
                        seq.currentTime = seqMsg.data;
                        break;
                    }

                    case "changeMIDIMessageSending": {
                        seq.externalMIDIPlayback = seqMsg.data;
                        break;
                    }

                    case "setPlaybackRate": {
                        seq.playbackRate = seqMsg.data;
                        break;
                    }

                    case "setLoopCount": {
                        seq.loopCount = seqMsg.data;
                        break;
                    }

                    case "setAutoNextSong": {
                        seq.autoNextSong = seqMsg.data;
                        break;
                    }

                    case "changeSong": {
                        switch (seqMsg.data.changeType) {
                            case "shuffleOff": {
                                seq.shuffleMode = false;
                                break;
                            }

                            case "shuffleOn": {
                                seq.shuffleMode = true;
                                break;
                            }

                            case "index": {
                                if (seqMsg.data.data !== undefined) {
                                    try {
                                        seq.songIndex = seqMsg.data.data;
                                    } catch (error) {
                                        this.handleSequencerError(
                                            m.data.id,
                                            error as Error,
                                            true
                                        );
                                    }
                                }
                                break;
                            }
                        }
                        break;
                    }

                    case "getMIDI": {
                        if (!seq.midiData) {
                            this.post({
                                type: "sequencerReturn",
                                data: {
                                    type: "getMIDIError",
                                    data: new Error("No MIDI is loaded!"),
                                    id: m.data.id
                                },
                                currentTime: this.synthesizer.currentTime
                            });
                            break;
                        }
                        this.post({
                            type: "sequencerReturn",
                            data: {
                                type: "getMIDI",
                                data: seq.midiData,
                                id: m.data.id
                            },
                            currentTime: this.synthesizer.currentTime
                        });
                        break;
                    }

                    case "setSkipToFirstNote": {
                        seq.skipToFirstNoteOn = seqMsg.data;
                        break;
                    }

                    default: {
                        break;
                    }
                }
                break;
            }

            case "soundBankManager": {
                try {
                    const sfManager = this.synthesizer.soundBankManager;
                    const sfManMsg = m.data;
                    switch (sfManMsg.type) {
                        case "addSoundBank": {
                            const font = SoundBankLoader.fromArrayBuffer(
                                sfManMsg.data.soundBankBuffer
                            );
                            sfManager.addSoundBank(
                                font,
                                sfManMsg.data.id,
                                sfManMsg.data.bankOffset
                            );
                            this.postReady("soundBankManager", null);
                            break;
                        }

                        case "deleteSoundBank": {
                            sfManager.deleteSoundBank(sfManMsg.data);
                            this.postReady("soundBankManager", null);
                            break;
                        }

                        case "rearrangeSoundBanks": {
                            sfManager.priorityOrder = sfManMsg.data;
                            this.postReady("soundBankManager", null);
                        }
                    }
                } catch (error) {
                    this.post({
                        type: "soundBankError",
                        data: error as Error,
                        currentTime: this.synthesizer.currentTime
                    });
                    this.postError("soundBankManager", error as Error);
                }
                break;
            }

            case "requestSynthesizerSnapshot": {
                const snapshot = this.synthesizer.getSnapshot();
                this.postReady("synthesizerSnapshot", snapshot);
                break;
            }

            case "requestNewSequencer": {
                this.createNewSequencer();
                break;
            }

            case "setLogLevel": {
                SpessaLog.setLogLevel(
                    m.data.enableInfo,
                    m.data.enableWarning,
                    m.data.enableGroup
                );
                break;
            }

            case "destroyWorklet": {
                this.destroy();
                break;
            }

            default: {
                SpessaLog.warn("Unrecognized event!", m);
                break;
            }
        }
    }
}
