/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    /**
     * The owner has not chosen a session yet.
     */
    3: { message: "NoSession" },
    /**
     * Another account has the user's place.
     */
    4: { message: "Kept" },
    /**
     * A score or a best round is less than before.
     */
    5: { message: "GoesBack" }
};
