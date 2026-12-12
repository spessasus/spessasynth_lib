import { SpessaLog } from "spessasynth_core";
import { ConsoleColors } from "../utils/other";
import type { Sequencer } from "../sequencer/sequencer";
import type { BasicSynthesizer } from "../synthesizer/basic/basic_synthesizer";

/**
 * Midi_handler.js
 * purpose: handles the connection between MIDI devices and synthesizer/sequencer via Web MIDI API
 */

/**
 * Wrapper around the Web MIDI API's `MIDIPort`.
 *
 * @group Web MIDI
 */
export class LibMIDIPort {
    /**
     * The actual Web MIDI API port.
     */
    public readonly port: MIDIPort;

    protected constructor(port: MIDIPort) {
        this.port = port;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The `id` read-only property of the MIDIPort interface returns the unique ID of the port.
     */
    public get id() {
        return this.port.id;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The `name` read-only property of the MIDIPort interface returns the system name of the port.
     */
    public get name() {
        return this.port.name;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The `manufacturer` read-only property of the MIDIPort interface returns the manufacturer of the port.
     */
    public get manufacturer() {
        return this.port.manufacturer;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * The `version` read-only property of the MIDIPort interface returns the version of the port.
     */
    public get version() {
        return this.port.version;
    }
}

/**
 * Wrapper around the Web MIDI API's `MIDIInput`.
 *
 * @group Web MIDI
 */
export class LibMIDIInput extends LibMIDIPort {
    /**
     * The actual Web MIDI API port.
     */
    public readonly port: MIDIInput;

    /**
     * The connected synthesizers and the MIDI port each one receives this input on.
     */
    private readonly connectedSynths = new Map<BasicSynthesizer, number>();

    /**
     * @internal
     * @param input
     */
    public constructor(input: MIDIInput) {
        super(input);
        this.port = input;
        input.onmidimessage = (e) => {
            if (!e.data) return;
            for (const [s, port] of this.connectedSynths) {
                s.sendMessage(e.data, { port });
            }
        };
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Connects the input to a given synth, listening for all incoming events.
     * Connecting a synth again changes its port.
     * @param synth The synth to connect to.
     * @param port The MIDI port the synth receives this input on: 0 is port A (channels 0-15),
     * 1 is port B (channels 16-31) and so on, up to 127.
     * An F5 port select from the device overrides it, like it does for every other input.
     */
    public connect(synth: BasicSynthesizer, port = 0) {
        if (!Number.isSafeInteger(port) || port < 0 || port > 127) {
            throw new Error(`Invalid MIDI port: ${port}.`);
        }
        this.connectedSynths.set(synth, port);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Disconnects the input from a given synth.
     * @param synth The synth to disconnect from.
     */
    public disconnect(synth: BasicSynthesizer) {
        this.connectedSynths.delete(synth);
    }
}

/**
 * Wrapper around the Web MIDI API's `MIDIOutput`.
 *
 * @group Web MIDI
 */
export class LibMIDIOutput extends LibMIDIPort {
    /**
     * The actual Web MIDI API port.
     */
    public readonly port: MIDIOutput;

    /**
     * @internal
     * @param output
     */
    public constructor(output: MIDIOutput) {
        super(output);
        this.port = output;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Connects a given sequencer to the output, playing back the MIDI file to it.
     * @param seq The sequencer to connect.
     * @param port The device port this output plays: 0 is port A, 1 is port B and so on.
     * See {@link Sequencer.connectMIDIOutput}.
     */
    public connect(seq: Sequencer, port = 0) {
        seq.connectMIDIOutput(this.port, port);
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Disconnects a sequencer from the output.
     * @param seq The sequencer to disconnect.
     */
    public disconnect(seq: Sequencer) {
        seq.disconnectMIDIOutput(this.port);
    }
}

// noinspection JSUnusedGlobalSymbols
/**
 * Provides an easy way to connect physical MIDI devices
 * to the synthesizer and sequencer using the Web MIDI API.
 *
 * @group Web MIDI
 */
export class MIDIDeviceHandler {
    /**
     * The available MIDI inputs. ID maps to the input.
     */
    public readonly inputs = new Map<string, LibMIDIInput>();
    /**
     * The available MIDI outputs. ID maps to the output.
     */
    public readonly outputs = new Map<string, LibMIDIOutput>();

    /**
     * Called after a device was connected or disconnected, once {@link MIDIDeviceHandler.inputs} and {@link MIDIDeviceHandler.outputs} are updated.
     *
     * > **Note**
     * >
     * > A device that gets reconnected gets a new {@link LibMIDIInput} or {@link LibMIDIOutput} wrapper,
     * > so it needs to be connected again. The previous wrapper stops working.
     */
    public onDeviceChange?: () => unknown;

    private constructor(access: MIDIAccess) {
        for (const [key, value] of access.inputs.entries()) {
            this.inputs.set(key, new LibMIDIInput(value));
        }
        for (const [key, value] of access.outputs.entries()) {
            this.outputs.set(key, new LibMIDIOutput(value));
        }
        access.onstatechange = (e) => {
            const port = e.port;
            if (!port) return;
            const map = port.type === "input" ? this.inputs : this.outputs;
            if (port.state === "disconnected") {
                if (!map.delete(port.id)) return;
            } else if (map.has(port.id)) {
                return;
            } else if (port.type === "input") {
                this.inputs.set(port.id, new LibMIDIInput(port as MIDIInput));
            } else {
                this.outputs.set(
                    port.id,
                    new LibMIDIOutput(port as MIDIOutput)
                );
            }
            this.onDeviceChange?.();
        };
    }

    /**
     * Initializes the connection to physical MIDI devices.
     * @param requestSysEx If the System Exclusive access should be requested.
     * If it is denied, the access without System Exclusive messages is requested instead.
     * @returns The MIDI device handler.
     * @throws Error If the MIDI devices fail to initialize or the Web MIDI API is not supported.
     */
    public static async createMIDIDeviceHandler(
        requestSysEx = true
    ): Promise<MIDIDeviceHandler> {
        if (!navigator.requestMIDIAccess) {
            throw new Error("Web MIDI API is not supported.");
        }
        let access: MIDIAccess;
        try {
            access = await navigator.requestMIDIAccess({
                sysex: requestSysEx,
                software: true
            });
        } catch (error) {
            if (!requestSysEx) throw error;
            SpessaLog.warn(
                "System Exclusive MIDI access denied, retrying without it:",
                error
            );
            access = await navigator.requestMIDIAccess({ software: true });
        }
        SpessaLog.info("%cMIDI handler created!", ConsoleColors.recognized);
        return new MIDIDeviceHandler(access);
    }
}
