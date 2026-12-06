-- Gender, only if the member chooses to say. '' = not answered. gender_note is the member's
-- own words and is used only with gender = 'other'.
ALTER TABLE profiles ADD COLUMN gender TEXT NOT NULL DEFAULT ''
    CHECK (gender IN ('', 'female', 'male', 'nonbinary', 'other'));
ALTER TABLE profiles ADD COLUMN gender_note TEXT NOT NULL DEFAULT '';
