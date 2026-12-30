/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    /**
     * There are fewer spins than before, or a newer round without one more, or the last round is an older one or not as it was.
     */
    2: { message: "GoesBack" }
};
