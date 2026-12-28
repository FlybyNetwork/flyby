/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    2: { message: "NotAllowed" },
    /**
     * The owner has not chosen a session yet.
     */
    3: { message: "NoSession" },
    /**
     * Another account has the user's place.
     */
    4: { message: "Kept" }
};
