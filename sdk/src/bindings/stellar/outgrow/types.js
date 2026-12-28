/**
* Error Enum: Error
*/
export const Error = {
    1: { message: "BadState" },
    2: { message: "NotAllowed" },
    /**
     * More or less went out and stayed than was there and came in, or somebody got more than everybody.
     */
    3: { message: "DoesNotAddUp" },
    /**
     * The round is not newer than the last, or a total is less than the last one and this round make.
     */
    4: { message: "GoesBack" }
};
