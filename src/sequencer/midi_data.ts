import { BasicMIDI, MIDITrack, SpessaSynthCoreUtils } from "spessasynth_core";

const { readBinaryString } = SpessaSynthCoreUtils;

/**
 * A simplified version of the {@link MIDITrack}, accessible at all times from the {@link Sequencer}.
 * This data does not contain any events.
 *
 * @group Sequencer.MIDI Data
 */
export class MIDIDataTrack extends MIDITrack {
    /**
     * THIS DATA WILL BE EMPTY! USE {@link Sequencer.getMIDI} TO GET THE ACTUAL DATA!
     */
    public events: never[] = [];

    public constructor(track: MIDITrack) {
        super();
        super.copyFrom(track);
        this.events = [];
    }
}

/**
 * A simplified version of {@link BasicMIDI}, accessible at all times from the {@link Sequencer}.
 * Use {@link Sequencer.getMIDI} to get the actual sequence.
 * This class contains all properties that {@link BasicMIDI} does, except for tracks, timeline and the embedded sound bank.
 *
 * @group Sequencer.MIDI Data
 */
export class MIDIData extends BasicMIDI {
    public override tracks: MIDIDataTrack[];
    /**
     * THIS DATA WILL BE EMPTY! USE {@link Sequencer.getMIDI} TO GET THE ACTUAL DATA!
     */
    public override timeline: never[] = [];

    /**
     * THIS DATA WILL BE EMPTY! USE {@link Sequencer.getMIDI} TO GET THE ACTUAL DATA!
     */
    public override embeddedSoundBank = undefined;

    /**
     * The byte length of the sound bank if it exists.
     */
    public readonly embeddedSoundBankSize?: number;

    /**
     * If the embedded sound bank is an SFe bank, for example the one of a converted tracker module.
     * Writing such a bank as SF2 may lose data.
     */
    public readonly embeddedSoundBankIsSFe: boolean;

    public constructor(mid: BasicMIDI) {
        super();
        super.copyMetadataFrom(mid);
        this.tracks = mid.tracks.map((t) => new MIDIDataTrack(t));
        // Another MIDIData, or one cloned from the worker (a plain object without the bank)
        if (mid instanceof MIDIData || "embeddedSoundBankIsSFe" in mid) {
            const data = mid as MIDIData;
            this.embeddedSoundBankSize = data.embeddedSoundBankSize;
            this.embeddedSoundBankIsSFe = data.embeddedSoundBankIsSFe;
            return;
        }
        const bank = mid?.embeddedSoundBank;
        this.embeddedSoundBankSize = bank?.byteLength;
        // Core reads a bank as SFe only when its form type is exactly "SFe4".
        // It is at bytes 8 to 11, or 12 to 15 in a RIFS file (the size takes 8 bytes)
        // A detached buffer has a byte length of 0, so it is not viewed
        let isSFe = false;
        if (bank && bank.byteLength >= 12) {
            const bytes = new Uint8Array(bank);
            const formStart = readBinaryString(bytes, 4) === "RIFS" ? 12 : 8;
            isSFe =
                bytes.length >= formStart + 4 &&
                readBinaryString(bytes, 4, formStart) === "SFe4";
        }
        this.embeddedSoundBankIsSFe = isSFe;
    }
}
