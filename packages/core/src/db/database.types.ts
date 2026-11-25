export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: {
      accounts: {
        Row: {
          created_at: string;
          created_by: string | null;
          currency: string;
          deleted_at: string | null;
          household_id: string;
          id: string;
          is_active: boolean;
          name: string;
          opening_balance_minor: number;
          sort_order: number;
          type: Database['public']['Enums']['account_type'];
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          created_by?: string | null;
          currency: string;
          deleted_at?: string | null;
          household_id: string;
          id?: string;
          is_active?: boolean;
          name: string;
          opening_balance_minor?: number;
          sort_order?: number;
          type: Database['public']['Enums']['account_type'];
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          created_by?: string | null;
          currency?: string;
          deleted_at?: string | null;
          household_id?: string;
          id?: string;
          is_active?: boolean;
          name?: string;
          opening_balance_minor?: number;
          sort_order?: number;
          type?: Database['public']['Enums']['account_type'];
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'accounts_currency_fkey';
            columns: ['currency'];
            isOneToOne: false;
            referencedRelation: 'currencies';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'accounts_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      advisor_actions: {
        Row: {
          created_at: string;
          household_id: string;
          id: string;
          kind: string;
          payload: NonNullable<Json>;
          resolved_at: string | null;
          result_id: string | null;
          status: string;
          summary: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          household_id: string;
          id?: string;
          kind: string;
          payload: NonNullable<Json>;
          resolved_at?: string | null;
          result_id?: string | null;
          status?: string;
          summary: string;
          user_id?: string;
        };
        Update: {
          created_at?: string;
          household_id?: string;
          id?: string;
          kind?: string;
          payload?: NonNullable<Json>;
          resolved_at?: string | null;
          result_id?: string | null;
          status?: string;
          summary?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'advisor_actions_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'advisor_actions_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      advisor_messages: {
        Row: {
          channel: string;
          content: string;
          created_at: string;
          household_id: string;
          id: string;
          role: string;
          scope: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          channel: string;
          content: string;
          created_at?: string;
          household_id: string;
          id?: string;
          role: string;
          scope?: string | null;
          user_id?: string;
        };
        Update: {
          channel?: string;
          content?: string;
          created_at?: string;
          household_id?: string;
          id?: string;
          role?: string;
          scope?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'advisor_messages_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'advisor_messages_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      ai_parse_cache: {
        Row: {
          content_hash: string;
          created_at: string;
          expires_at: string;
          household_id: string;
          id: number;
          model: string;
          prompt_version: string;
          purpose: string;
          result: NonNullable<Json>;
          rules_version: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          content_hash: string;
          created_at?: string;
          expires_at: string;
          household_id: string;
          id?: never;
          model: string;
          prompt_version: string;
          purpose: string;
          result: NonNullable<Json>;
          rules_version: string;
          user_id?: string;
        };
        Update: {
          content_hash?: string;
          created_at?: string;
          expires_at?: string;
          household_id?: string;
          id?: never;
          model?: string;
          prompt_version?: string;
          purpose?: string;
          result?: NonNullable<Json>;
          rules_version?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'ai_parse_cache_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'ai_parse_cache_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      audit_log: {
        Row: {
          action: string;
          actor_user_id: string | null;
          after: Json | null;
          before: Json | null;
          channel: Database['public']['Enums']['audit_channel'];
          created_at: string;
          entity_id: string;
          entity_type: string;
          household_id: string;
          id: number;
        };
        ComputedFields: never;
        Insert: {
          action: string;
          actor_user_id?: string | null;
          after?: Json | null;
          before?: Json | null;
          channel: Database['public']['Enums']['audit_channel'];
          created_at?: string;
          entity_id: string;
          entity_type: string;
          household_id: string;
          id?: never;
        };
        Update: {
          action?: string;
          actor_user_id?: string | null;
          after?: Json | null;
          before?: Json | null;
          channel?: Database['public']['Enums']['audit_channel'];
          created_at?: string;
          entity_id?: string;
          entity_type?: string;
          household_id?: string;
          id?: never;
        };
        Relationships: [
          {
            foreignKeyName: 'audit_log_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      bank_accounts: {
        Row: {
          account_id: string | null;
          adjust_opening: boolean;
          balance_minor: number | null;
          card_type: string | null;
          connection_id: string;
          created_at: string;
          currency: string | null;
          currency_numeric: number;
          external_id: string;
          household_id: string;
          iban: string | null;
          id: string;
          import_enabled: boolean;
          is_shared: boolean;
          kind: string;
          linked_at: string | null;
          masked_pan: string | null;
          title: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          account_id?: string | null;
          adjust_opening?: boolean;
          balance_minor?: number | null;
          card_type?: string | null;
          connection_id: string;
          created_at?: string;
          currency?: string | null;
          currency_numeric: number;
          external_id: string;
          household_id: string;
          iban?: string | null;
          id?: string;
          import_enabled?: boolean;
          is_shared?: boolean;
          kind: string;
          linked_at?: string | null;
          masked_pan?: string | null;
          title: string;
          updated_at?: string;
        };
        Update: {
          account_id?: string | null;
          adjust_opening?: boolean;
          balance_minor?: number | null;
          card_type?: string | null;
          connection_id?: string;
          created_at?: string;
          currency?: string | null;
          currency_numeric?: number;
          external_id?: string;
          household_id?: string;
          iban?: string | null;
          id?: string;
          import_enabled?: boolean;
          is_shared?: boolean;
          kind?: string;
          linked_at?: string | null;
          masked_pan?: string | null;
          title?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'bank_accounts_currency_fkey';
            columns: ['currency'];
            isOneToOne: false;
            referencedRelation: 'currencies';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'bank_accounts_household_id_account_id_fkey';
            columns: ['household_id', 'account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'bank_accounts_household_id_connection_id_fkey';
            columns: ['household_id', 'connection_id'];
            isOneToOne: false;
            referencedRelation: 'bank_connections';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'bank_accounts_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      bank_connections: {
        Row: {
          client_name: string | null;
          connected_at: string | null;
          created_at: string;
          disconnected_at: string | null;
          external_client_id: string;
          household_id: string;
          id: string;
          last_error: string | null;
          last_event_at: string | null;
          provider: string;
          status: string;
          updated_at: string;
          user_id: string;
          webhook_status: string;
        };
        ComputedFields: never;
        Insert: {
          client_name?: string | null;
          connected_at?: string | null;
          created_at?: string;
          disconnected_at?: string | null;
          external_client_id: string;
          household_id: string;
          id?: string;
          last_error?: string | null;
          last_event_at?: string | null;
          provider?: string;
          status?: string;
          updated_at?: string;
          user_id: string;
          webhook_status?: string;
        };
        Update: {
          client_name?: string | null;
          connected_at?: string | null;
          created_at?: string;
          disconnected_at?: string | null;
          external_client_id?: string;
          household_id?: string;
          id?: string;
          last_error?: string | null;
          last_event_at?: string | null;
          provider?: string;
          status?: string;
          updated_at?: string;
          user_id?: string;
          webhook_status?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'bank_connections_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bank_connections_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      bank_import_jobs: {
        Row: {
          attempts: number;
          bank_account_id: string;
          connection_id: string;
          created_at: string;
          cursor_at: string;
          error: string | null;
          finished_at: string | null;
          from_at: string;
          household_id: string;
          id: string;
          imported: number;
          next_run_at: string;
          status: string;
          to_at: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          attempts?: number;
          bank_account_id: string;
          connection_id: string;
          created_at?: string;
          cursor_at: string;
          error?: string | null;
          finished_at?: string | null;
          from_at: string;
          household_id: string;
          id?: string;
          imported?: number;
          next_run_at?: string;
          status?: string;
          to_at: string;
          updated_at?: string;
        };
        Update: {
          attempts?: number;
          bank_account_id?: string;
          connection_id?: string;
          created_at?: string;
          cursor_at?: string;
          error?: string | null;
          finished_at?: string | null;
          from_at?: string;
          household_id?: string;
          id?: string;
          imported?: number;
          next_run_at?: string;
          status?: string;
          to_at?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'bank_import_jobs_household_id_bank_account_id_fkey';
            columns: ['household_id', 'bank_account_id'];
            isOneToOne: false;
            referencedRelation: 'bank_accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'bank_import_jobs_household_id_connection_id_fkey';
            columns: ['household_id', 'connection_id'];
            isOneToOne: false;
            referencedRelation: 'bank_connections';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'bank_import_jobs_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      bank_items: {
        Row: {
          amount_minor: number;
          balance_minor: number | null;
          bank_account_id: string;
          comment: string | null;
          connection_id: string;
          created_at: string;
          currency: string | null;
          description: string | null;
          duplicate_of: string | null;
          error: string | null;
          external_id: string;
          hold: boolean;
          household_id: string;
          id: string;
          mcc: number | null;
          occurred_at: string;
          operation_amount_minor: number | null;
          operation_currency: string | null;
          provider: string;
          review_status: string;
          status: string;
          transaction_id: string | null;
          transfer_id: string | null;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          balance_minor?: number | null;
          bank_account_id: string;
          comment?: string | null;
          connection_id: string;
          created_at?: string;
          currency?: string | null;
          description?: string | null;
          duplicate_of?: string | null;
          error?: string | null;
          external_id: string;
          hold?: boolean;
          household_id: string;
          id?: string;
          mcc?: number | null;
          occurred_at: string;
          operation_amount_minor?: number | null;
          operation_currency?: string | null;
          provider?: string;
          review_status?: string;
          status?: string;
          transaction_id?: string | null;
          transfer_id?: string | null;
          updated_at?: string;
        };
        Update: {
          amount_minor?: number;
          balance_minor?: number | null;
          bank_account_id?: string;
          comment?: string | null;
          connection_id?: string;
          created_at?: string;
          currency?: string | null;
          description?: string | null;
          duplicate_of?: string | null;
          error?: string | null;
          external_id?: string;
          hold?: boolean;
          household_id?: string;
          id?: string;
          mcc?: number | null;
          occurred_at?: string;
          operation_amount_minor?: number | null;
          operation_currency?: string | null;
          provider?: string;
          review_status?: string;
          status?: string;
          transaction_id?: string | null;
          transfer_id?: string | null;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'bank_items_duplicate_of_fkey';
            columns: ['duplicate_of'];
            isOneToOne: false;
            referencedRelation: 'transactions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bank_items_household_id_bank_account_id_fkey';
            columns: ['household_id', 'bank_account_id'];
            isOneToOne: false;
            referencedRelation: 'bank_accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'bank_items_household_id_connection_id_fkey';
            columns: ['household_id', 'connection_id'];
            isOneToOne: false;
            referencedRelation: 'bank_connections';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'bank_items_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bank_items_transaction_id_fkey';
            columns: ['transaction_id'];
            isOneToOne: false;
            referencedRelation: 'transactions';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bank_items_transfer_id_fkey';
            columns: ['transfer_id'];
            isOneToOne: false;
            referencedRelation: 'transfers';
            referencedColumns: ['id'];
          },
        ];
      };
      bot_drafts: {
        Row: {
          awaiting: string | null;
          chat_id: number;
          created_at: string;
          expires_at: string;
          household_id: string;
          id: number;
          kind: string;
          message_id: number | null;
          payload: NonNullable<Json>;
          result_id: string | null;
          status: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          awaiting?: string | null;
          chat_id: number;
          created_at?: string;
          expires_at?: string;
          household_id: string;
          id?: never;
          kind: string;
          message_id?: number | null;
          payload?: NonNullable<Json>;
          result_id?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          awaiting?: string | null;
          chat_id?: number;
          created_at?: string;
          expires_at?: string;
          household_id?: string;
          id?: never;
          kind?: string;
          message_id?: number | null;
          payload?: NonNullable<Json>;
          result_id?: string | null;
          status?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'bot_drafts_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'bot_drafts_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      budget_alerts: {
        Row: {
          budget_id: string;
          created_at: string;
          household_id: string;
          id: number;
          level: string;
          local_date: string;
          month: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          budget_id: string;
          created_at?: string;
          household_id: string;
          id?: never;
          level: string;
          local_date: string;
          month: string;
          user_id?: string;
        };
        Update: {
          budget_id?: string;
          created_at?: string;
          household_id?: string;
          id?: never;
          level?: string;
          local_date?: string;
          month?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'budget_alerts_household_id_budget_id_fkey';
            columns: ['household_id', 'budget_id'];
            isOneToOne: false;
            referencedRelation: 'budgets';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'budget_alerts_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      budget_limits: {
        Row: {
          amount_minor: number;
          budget_id: string;
          created_at: string;
          created_by: string | null;
          household_id: string;
          id: string;
          month: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          budget_id: string;
          created_at?: string;
          created_by?: string | null;
          household_id: string;
          id?: string;
          month: string;
          updated_at?: string;
        };
        Update: {
          amount_minor?: number;
          budget_id?: string;
          created_at?: string;
          created_by?: string | null;
          household_id?: string;
          id?: string;
          month?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'budget_limits_household_id_budget_id_fkey';
            columns: ['household_id', 'budget_id'];
            isOneToOne: false;
            referencedRelation: 'budgets';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'budget_limits_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      budgets: {
        Row: {
          category_id: string | null;
          created_at: string;
          created_by: string | null;
          deleted_at: string | null;
          household_id: string;
          id: string;
          updated_at: string;
          warn_pct: number;
        };
        ComputedFields: never;
        Insert: {
          category_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          deleted_at?: string | null;
          household_id: string;
          id?: string;
          updated_at?: string;
          warn_pct?: number;
        };
        Update: {
          category_id?: string | null;
          created_at?: string;
          created_by?: string | null;
          deleted_at?: string | null;
          household_id?: string;
          id?: string;
          updated_at?: string;
          warn_pct?: number;
        };
        Relationships: [
          {
            foreignKeyName: 'budgets_household_id_category_id_fkey';
            columns: ['household_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'budgets_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      categories: {
        Row: {
          created_at: string;
          deleted_at: string | null;
          household_id: string;
          icon: string | null;
          id: string;
          is_system: boolean;
          kind: Database['public']['Enums']['category_kind'];
          name: string;
          parent_id: string | null;
          sort_order: number;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          deleted_at?: string | null;
          household_id: string;
          icon?: string | null;
          id?: string;
          is_system?: boolean;
          kind?: Database['public']['Enums']['category_kind'];
          name: string;
          parent_id?: string | null;
          sort_order?: number;
          updated_at?: string;
        };
        Update: {
          created_at?: string;
          deleted_at?: string | null;
          household_id?: string;
          icon?: string | null;
          id?: string;
          is_system?: boolean;
          kind?: Database['public']['Enums']['category_kind'];
          name?: string;
          parent_id?: string | null;
          sort_order?: number;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'categories_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'categories_household_id_parent_id_fkey';
            columns: ['household_id', 'parent_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      currencies: {
        Row: {
          code: string;
          minor_units: number;
          name_uk: string;
        };
        ComputedFields: never;
        Insert: {
          code: string;
          minor_units: number;
          name_uk: string;
        };
        Update: {
          code?: string;
          minor_units?: number;
          name_uk?: string;
        };
        Relationships: [];
      };
      fx_rates: {
        Row: {
          base_currency: string;
          created_at: string;
          created_by: string | null;
          household_id: string | null;
          id: string;
          quote_currency: string;
          rate: number;
          rate_date: string;
          source: Database['public']['Enums']['fx_rate_source'];
        };
        ComputedFields: never;
        Insert: {
          base_currency: string;
          created_at?: string;
          created_by?: string | null;
          household_id?: string | null;
          id?: string;
          quote_currency: string;
          rate: number;
          rate_date: string;
          source: Database['public']['Enums']['fx_rate_source'];
        };
        Update: {
          base_currency?: string;
          created_at?: string;
          created_by?: string | null;
          household_id?: string | null;
          id?: string;
          quote_currency?: string;
          rate?: number;
          rate_date?: string;
          source?: Database['public']['Enums']['fx_rate_source'];
        };
        Relationships: [
          {
            foreignKeyName: 'fx_rates_base_currency_fkey';
            columns: ['base_currency'];
            isOneToOne: false;
            referencedRelation: 'currencies';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'fx_rates_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'fx_rates_quote_currency_fkey';
            columns: ['quote_currency'];
            isOneToOne: false;
            referencedRelation: 'currencies';
            referencedColumns: ['code'];
          },
        ];
      };
      goal_contributions: {
        Row: {
          amount_minor: number;
          created_at: string;
          goal_id: string;
          household_id: string;
          id: string;
          local_date: string;
          note: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          created_at?: string;
          goal_id: string;
          household_id: string;
          id?: string;
          local_date: string;
          note?: string | null;
          user_id?: string;
        };
        Update: {
          amount_minor?: number;
          created_at?: string;
          goal_id?: string;
          household_id?: string;
          id?: string;
          local_date?: string;
          note?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'goal_contributions_household_id_goal_id_fkey';
            columns: ['household_id', 'goal_id'];
            isOneToOne: false;
            referencedRelation: 'goals';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      goals: {
        Row: {
          account_id: string | null;
          archived_at: string | null;
          created_at: string;
          deadline: string | null;
          household_id: string;
          id: string;
          is_shared: boolean;
          name: string;
          priority: number;
          target_minor: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          account_id?: string | null;
          archived_at?: string | null;
          created_at?: string;
          deadline?: string | null;
          household_id: string;
          id?: string;
          is_shared?: boolean;
          name: string;
          priority?: number;
          target_minor: number;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          account_id?: string | null;
          archived_at?: string | null;
          created_at?: string;
          deadline?: string | null;
          household_id?: string;
          id?: string;
          is_shared?: boolean;
          name?: string;
          priority?: number;
          target_minor?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'goals_household_id_account_id_fkey';
            columns: ['household_id', 'account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'goals_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'goals_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      household_invites: {
        Row: {
          accepted_at: string | null;
          accepted_by: string | null;
          created_at: string;
          created_by: string;
          expires_at: string;
          household_id: string;
          id: string;
          revoked_at: string | null;
          role: Database['public']['Enums']['household_role'];
          token_hash: string;
        };
        ComputedFields: never;
        Insert: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          created_at?: string;
          created_by: string;
          expires_at?: string;
          household_id: string;
          id?: string;
          revoked_at?: string | null;
          role?: Database['public']['Enums']['household_role'];
          token_hash: string;
        };
        Update: {
          accepted_at?: string | null;
          accepted_by?: string | null;
          created_at?: string;
          created_by?: string;
          expires_at?: string;
          household_id?: string;
          id?: string;
          revoked_at?: string | null;
          role?: Database['public']['Enums']['household_role'];
          token_hash?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'household_invites_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      households: {
        Row: {
          ai_daily_limit_usd: number;
          base_currency: string;
          created_at: string;
          created_by: string | null;
          deleted_at: string | null;
          id: string;
          locale: string;
          month_start_day: number;
          name: string;
          time_zone: string;
          updated_at: string;
        };
        ComputedFields: never;
        Insert: {
          ai_daily_limit_usd?: number;
          base_currency?: string;
          created_at?: string;
          created_by?: string | null;
          deleted_at?: string | null;
          id?: string;
          locale?: string;
          month_start_day?: number;
          name: string;
          time_zone?: string;
          updated_at?: string;
        };
        Update: {
          ai_daily_limit_usd?: number;
          base_currency?: string;
          created_at?: string;
          created_by?: string | null;
          deleted_at?: string | null;
          id?: string;
          locale?: string;
          month_start_day?: number;
          name?: string;
          time_zone?: string;
          updated_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'households_base_currency_fkey';
            columns: ['base_currency'];
            isOneToOne: false;
            referencedRelation: 'currencies';
            referencedColumns: ['code'];
          },
        ];
      };
      llm_calls: {
        Row: {
          accepted: boolean | null;
          audio_seconds: number | null;
          corrected: boolean | null;
          cost_usd: number;
          created_at: string;
          error: string | null;
          household_id: string;
          id: number;
          input_tokens: number | null;
          latency_ms: number;
          model: string;
          output_tokens: number | null;
          prompt_version: string | null;
          provider: string;
          purpose: string;
          status: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          accepted?: boolean | null;
          audio_seconds?: number | null;
          corrected?: boolean | null;
          cost_usd?: number;
          created_at?: string;
          error?: string | null;
          household_id: string;
          id?: never;
          input_tokens?: number | null;
          latency_ms: number;
          model: string;
          output_tokens?: number | null;
          prompt_version?: string | null;
          provider: string;
          purpose: string;
          status: string;
          user_id?: string;
        };
        Update: {
          accepted?: boolean | null;
          audio_seconds?: number | null;
          corrected?: boolean | null;
          cost_usd?: number;
          created_at?: string;
          error?: string | null;
          household_id?: string;
          id?: never;
          input_tokens?: number | null;
          latency_ms?: number;
          model?: string;
          output_tokens?: number | null;
          prompt_version?: string | null;
          provider?: string;
          purpose?: string;
          status?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'llm_calls_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'llm_calls_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      merchant_rules: {
        Row: {
          category_id: string;
          created_at: string;
          hits: number;
          household_id: string;
          id: string;
          pattern: string;
          source: string;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          category_id: string;
          created_at?: string;
          hits?: number;
          household_id: string;
          id?: string;
          pattern: string;
          source?: string;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          category_id?: string;
          created_at?: string;
          hits?: number;
          household_id?: string;
          id?: string;
          pattern?: string;
          source?: string;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'merchant_rules_household_id_category_id_fkey';
            columns: ['household_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'merchant_rules_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'merchant_rules_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      price_alerts: {
        Row: {
          created_at: string;
          household_id: string;
          id: number;
          transaction_id: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          household_id: string;
          id?: never;
          transaction_id: string;
          user_id?: string;
        };
        Update: {
          created_at?: string;
          household_id?: string;
          id?: never;
          transaction_id?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'price_alerts_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'price_alerts_household_id_transaction_id_fkey';
            columns: ['household_id', 'transaction_id'];
            isOneToOne: false;
            referencedRelation: 'transactions';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      profiles: {
        Row: {
          created_at: string;
          default_account_id: string | null;
          display_name: string;
          household_id: string;
          id: string;
          notify_budget_telegram: boolean;
          notify_digest_telegram: boolean;
          notify_recurring_telegram: boolean;
          role: Database['public']['Enums']['household_role'];
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          default_account_id?: string | null;
          display_name: string;
          household_id: string;
          id?: string;
          notify_budget_telegram?: boolean;
          notify_digest_telegram?: boolean;
          notify_recurring_telegram?: boolean;
          role?: Database['public']['Enums']['household_role'];
          updated_at?: string;
          user_id: string;
        };
        Update: {
          created_at?: string;
          default_account_id?: string | null;
          display_name?: string;
          household_id?: string;
          id?: string;
          notify_budget_telegram?: boolean;
          notify_digest_telegram?: boolean;
          notify_recurring_telegram?: boolean;
          role?: Database['public']['Enums']['household_role'];
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'profiles_default_account_fk';
            columns: ['household_id', 'default_account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'profiles_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
      receipt_items: {
        Row: {
          amount_minor: number;
          category_id: string | null;
          category_source: string | null;
          household_id: string;
          id: string;
          name: string;
          needs_review: boolean;
          position: number;
          quantity: string | null;
          receipt_id: string;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          category_id?: string | null;
          category_source?: string | null;
          household_id: string;
          id?: string;
          name: string;
          needs_review?: boolean;
          position: number;
          quantity?: string | null;
          receipt_id: string;
        };
        Update: {
          amount_minor?: number;
          category_id?: string | null;
          category_source?: string | null;
          household_id?: string;
          id?: string;
          name?: string;
          needs_review?: boolean;
          position?: number;
          quantity?: string | null;
          receipt_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'receipt_items_household_id_category_id_fkey';
            columns: ['household_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'receipt_items_household_id_receipt_id_fkey';
            columns: ['household_id', 'receipt_id'];
            isOneToOne: false;
            referencedRelation: 'receipts';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      receipts: {
        Row: {
          account_id: string | null;
          confidence: number | null;
          created_at: string;
          currency: string | null;
          fiscal_number: string | null;
          household_id: string;
          id: string;
          image_hash: string;
          is_shared: boolean;
          merchant: string | null;
          mime_type: string | null;
          ocr_payload: Json | null;
          purchased_on: string | null;
          review: string[];
          saved_at: string | null;
          source: string;
          status: string;
          storage_path: string | null;
          total_minor: number | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          account_id?: string | null;
          confidence?: number | null;
          created_at?: string;
          currency?: string | null;
          fiscal_number?: string | null;
          household_id: string;
          id?: string;
          image_hash: string;
          is_shared?: boolean;
          merchant?: string | null;
          mime_type?: string | null;
          ocr_payload?: Json | null;
          purchased_on?: string | null;
          review?: string[];
          saved_at?: string | null;
          source?: string;
          status?: string;
          storage_path?: string | null;
          total_minor?: number | null;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          account_id?: string | null;
          confidence?: number | null;
          created_at?: string;
          currency?: string | null;
          fiscal_number?: string | null;
          household_id?: string;
          id?: string;
          image_hash?: string;
          is_shared?: boolean;
          merchant?: string | null;
          mime_type?: string | null;
          ocr_payload?: Json | null;
          purchased_on?: string | null;
          review?: string[];
          saved_at?: string | null;
          source?: string;
          status?: string;
          storage_path?: string | null;
          total_minor?: number | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'receipts_household_id_account_id_fkey';
            columns: ['household_id', 'account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'receipts_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'receipts_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      recurring_occurrences: {
        Row: {
          amount_minor: number;
          created_at: string;
          currency: string;
          due_date: string;
          household_id: string;
          id: string;
          payment_id: string;
          resolved_at: string | null;
          resolved_by: string | null;
          seq: number;
          status: string;
          transaction_id: string | null;
        };
        ComputedFields: never;
        Insert: {
          amount_minor: number;
          created_at?: string;
          currency: string;
          due_date: string;
          household_id: string;
          id?: string;
          payment_id: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          seq: number;
          status?: string;
          transaction_id?: string | null;
        };
        Update: {
          amount_minor?: number;
          created_at?: string;
          currency?: string;
          due_date?: string;
          household_id?: string;
          id?: string;
          payment_id?: string;
          resolved_at?: string | null;
          resolved_by?: string | null;
          seq?: number;
          status?: string;
          transaction_id?: string | null;
        };
        Relationships: [
          {
            foreignKeyName: 'recurring_occurrences_household_id_payment_id_fkey';
            columns: ['household_id', 'payment_id'];
            isOneToOne: false;
            referencedRelation: 'recurring_payments';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'recurring_occurrences_household_id_transaction_id_fkey';
            columns: ['household_id', 'transaction_id'];
            isOneToOne: false;
            referencedRelation: 'transactions';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      recurring_payments: {
        Row: {
          account_id: string;
          active: boolean;
          amount_minor: number;
          anchor_date: string;
          category_id: string | null;
          created_at: string;
          currency: string;
          frequency: string;
          household_id: string;
          id: string;
          interval_count: number;
          is_shared: boolean;
          merchant: string | null;
          name: string;
          next_due: string;
          next_seq: number;
          remind: boolean;
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          account_id: string;
          active?: boolean;
          amount_minor: number;
          anchor_date: string;
          category_id?: string | null;
          created_at?: string;
          currency?: string;
          frequency?: string;
          household_id: string;
          id?: string;
          interval_count?: number;
          is_shared?: boolean;
          merchant?: string | null;
          name: string;
          next_due?: string;
          next_seq?: number;
          remind?: boolean;
          type?: Database['public']['Enums']['transaction_type'];
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          account_id?: string;
          active?: boolean;
          amount_minor?: number;
          anchor_date?: string;
          category_id?: string | null;
          created_at?: string;
          currency?: string;
          frequency?: string;
          household_id?: string;
          id?: string;
          interval_count?: number;
          is_shared?: boolean;
          merchant?: string | null;
          name?: string;
          next_due?: string;
          next_seq?: number;
          remind?: boolean;
          type?: Database['public']['Enums']['transaction_type'];
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'recurring_payments_household_id_account_id_fkey';
            columns: ['household_id', 'account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'recurring_payments_household_id_category_id_fkey';
            columns: ['household_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'recurring_payments_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'recurring_payments_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      telegram_link_tokens: {
        Row: {
          created_at: string;
          expires_at: string;
          household_id: string;
          token_hash: string;
          used_at: string | null;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          expires_at?: string;
          household_id: string;
          token_hash: string;
          used_at?: string | null;
          user_id: string;
        };
        Update: {
          created_at?: string;
          expires_at?: string;
          household_id?: string;
          token_hash?: string;
          used_at?: string | null;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'telegram_link_tokens_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      telegram_links: {
        Row: {
          created_at: string;
          household_id: string;
          id: string;
          revoked_at: string | null;
          status: Database['public']['Enums']['telegram_link_status'];
          telegram_user_id: number;
          telegram_username: string | null;
          updated_at: string;
          user_id: string;
          verified_at: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          household_id: string;
          id?: string;
          revoked_at?: string | null;
          status?: Database['public']['Enums']['telegram_link_status'];
          telegram_user_id: number;
          telegram_username?: string | null;
          updated_at?: string;
          user_id: string;
          verified_at?: string;
        };
        Update: {
          created_at?: string;
          household_id?: string;
          id?: string;
          revoked_at?: string | null;
          status?: Database['public']['Enums']['telegram_link_status'];
          telegram_user_id?: number;
          telegram_username?: string | null;
          updated_at?: string;
          user_id?: string;
          verified_at?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'telegram_links_household_id_user_id_fkey';
            columns: ['household_id', 'user_id'];
            isOneToOne: false;
            referencedRelation: 'profiles';
            referencedColumns: ['household_id', 'user_id'];
          },
        ];
      };
      transactions: {
        Row: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id?: string | null;
          created_at?: string;
          currency: string;
          deleted_at?: string | null;
          fx_rate?: number | null;
          fx_rate_date?: string | null;
          fx_rate_source?: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id?: string;
          idempotency_key?: string | null;
          is_shared?: boolean;
          local_date: string;
          merchant?: string | null;
          note?: string | null;
          occurred_at?: string;
          raw_input?: string | null;
          receipt_id?: string | null;
          source?: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          account_id?: string;
          amount_minor?: number;
          base_amount_minor?: number;
          category_id?: string | null;
          created_at?: string;
          currency?: string;
          deleted_at?: string | null;
          fx_rate?: number | null;
          fx_rate_date?: string | null;
          fx_rate_source?: Database['public']['Enums']['fx_rate_source'] | null;
          household_id?: string;
          id?: string;
          idempotency_key?: string | null;
          is_shared?: boolean;
          local_date?: string;
          merchant?: string | null;
          note?: string | null;
          occurred_at?: string;
          raw_input?: string | null;
          receipt_id?: string | null;
          source?: Database['public']['Enums']['transaction_source'];
          type?: Database['public']['Enums']['transaction_type'];
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'transactions_currency_fkey';
            columns: ['currency'];
            isOneToOne: false;
            referencedRelation: 'currencies';
            referencedColumns: ['code'];
          },
          {
            foreignKeyName: 'transactions_household_id_account_id_fkey';
            columns: ['household_id', 'account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'transactions_household_id_category_id_fkey';
            columns: ['household_id', 'category_id'];
            isOneToOne: false;
            referencedRelation: 'categories';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'transactions_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'transactions_receipt_fk';
            columns: ['household_id', 'receipt_id'];
            isOneToOne: false;
            referencedRelation: 'receipts';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      transfers: {
        Row: {
          created_at: string;
          deleted_at: string | null;
          from_account_id: string;
          from_amount_minor: number;
          fx_rate: number | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          local_date: string;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          source: Database['public']['Enums']['transaction_source'];
          to_account_id: string;
          to_amount_minor: number;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          created_at?: string;
          deleted_at?: string | null;
          from_account_id: string;
          from_amount_minor: number;
          fx_rate?: number | null;
          fx_rate_source?: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id?: string;
          idempotency_key?: string | null;
          local_date: string;
          note?: string | null;
          occurred_at?: string;
          raw_input?: string | null;
          source?: Database['public']['Enums']['transaction_source'];
          to_account_id: string;
          to_amount_minor: number;
          updated_at?: string;
          user_id?: string;
        };
        Update: {
          created_at?: string;
          deleted_at?: string | null;
          from_account_id?: string;
          from_amount_minor?: number;
          fx_rate?: number | null;
          fx_rate_source?: Database['public']['Enums']['fx_rate_source'] | null;
          household_id?: string;
          id?: string;
          idempotency_key?: string | null;
          local_date?: string;
          note?: string | null;
          occurred_at?: string;
          raw_input?: string | null;
          source?: Database['public']['Enums']['transaction_source'];
          to_account_id?: string;
          to_amount_minor?: number;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'transfers_household_id_fkey';
            columns: ['household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
          {
            foreignKeyName: 'transfers_household_id_from_account_id_fkey';
            columns: ['household_id', 'from_account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
          {
            foreignKeyName: 'transfers_household_id_to_account_id_fkey';
            columns: ['household_id', 'to_account_id'];
            isOneToOne: false;
            referencedRelation: 'accounts';
            referencedColumns: ['household_id', 'id'];
          },
        ];
      };
      user_preferences: {
        Row: {
          current_household_id: string | null;
          locale: string | null;
          updated_at: string;
          user_id: string;
        };
        ComputedFields: never;
        Insert: {
          current_household_id?: string | null;
          locale?: string | null;
          updated_at?: string;
          user_id: string;
        };
        Update: {
          current_household_id?: string | null;
          locale?: string | null;
          updated_at?: string;
          user_id?: string;
        };
        Relationships: [
          {
            foreignKeyName: 'user_preferences_current_household_id_fkey';
            columns: ['current_household_id'];
            isOneToOne: false;
            referencedRelation: 'households';
            referencedColumns: ['id'];
          },
        ];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      accept_household_invite: {
        Args: { p_display_name: string; p_token: string };
        Returns: string;
      };
      account_balances: {
        Args: { p_household_id: string };
        Returns: {
          account_id: string;
          balance_minor: number;
          currency: string;
        }[];
      };
      account_valuations: {
        Args: { p_household_id: string; p_on?: string };
        Returns: {
          account_id: string;
          balance_minor: number;
          base_balance_minor: number;
          base_currency: string;
          currency: string;
          fx_rate: number;
          fx_rate_date: string;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'];
        }[];
      };
      ai_usage_today: {
        Args: { p_household_id: string };
        Returns: {
          limit_usd: number;
          local_date: string;
          spent_usd: number;
        }[];
      };
      analytics_currencies: {
        Args: { p_household_id: string };
        Returns: {
          code: string;
        }[];
      };
      analytics_merchants: {
        Args: {
          p_account_id?: string;
          p_category_ids?: string[];
          p_currency?: string;
          p_from: string;
          p_household_id: string;
          p_is_shared?: boolean;
          p_limit?: number;
          p_to: string;
          p_user_id?: string;
        };
        Returns: {
          merchant: string;
          missing_count: number;
          total_minor: number;
          tx_count: number;
        }[];
      };
      analytics_totals: {
        Args: {
          p_account_id?: string;
          p_bucket?: string;
          p_category_ids?: string[];
          p_currency?: string;
          p_from: string;
          p_household_id: string;
          p_is_shared?: boolean;
          p_to: string;
          p_user_id?: string;
        };
        Returns: {
          bucket: string;
          category_id: string;
          missing_count: number;
          total_minor: number;
          tx_count: number;
          type: Database['public']['Enums']['transaction_type'];
        }[];
      };
      bank_can_manage: { Args: { p_connection_id: string }; Returns: boolean };
      bot_budget_recipients: {
        Args: { p_household_id: string };
        Returns: {
          telegram_user_id: number;
          user_id: string;
        }[];
      };
      bot_claim_jobs: {
        Args: { p_kind: string; p_limit?: number };
        Returns: {
          attempts: number;
          household_id: string;
          id: number;
          payload: Json;
          time_zone: string;
        }[];
      };
      bot_claim_update: { Args: { p_update_id: number }; Returns: boolean };
      bot_defer_job: { Args: { p_job_id: number; p_until: string }; Returns: undefined };
      bot_digest_recipients: {
        Args: { p_household_id: string };
        Returns: {
          telegram_user_id: number;
          user_id: string;
        }[];
      };
      bot_finish_job: { Args: { p_error?: string; p_job_id: number }; Returns: undefined };
      bot_owner_recipients: {
        Args: { p_household_id: string };
        Returns: {
          telegram_user_id: number;
          user_id: string;
        }[];
      };
      bot_recurring_reminder: {
        Args: { p_occurrence_id: string };
        Returns: {
          amount_minor: number;
          currency: string;
          due_date: string;
          household_id: string;
          name: string;
          occurrence_id: string;
          payment_id: string;
          telegram_user_id: number;
          type: Database['public']['Enums']['transaction_type'];
          user_id: string;
        }[];
      };
      bot_release_update: { Args: { p_update_id: number }; Returns: undefined };
      bot_resolve_telegram_user: { Args: { p_telegram_user_id: number }; Returns: string };
      bot_run_schedules: {
        Args: { p_now?: string };
        Returns: {
          digests: number;
          monthly_digests: number;
          occurrences: number;
        }[];
      };
      budget_status: {
        Args: { p_from: string; p_household_id: string; p_to: string };
        Returns: {
          amount_minor: number;
          budget_id: string;
          category_id: string;
          limit_month: string;
          remaining_minor: number;
          spent_minor: number;
          status: string;
          used_pct: number;
          warn_pct: number;
        }[];
      };
      claim_budget_alert: {
        Args: { p_budget_id: string; p_level: string; p_local_date: string; p_month: string };
        Returns: boolean;
      };
      claim_price_alert: { Args: { p_transaction_id: string }; Returns: boolean };
      configure_bank_connection: {
        Args: { p_connection_id: string; p_import_months?: number; p_mappings: Json };
        Returns: Json;
      };
      confirm_receipt: {
        Args: {
          p_account_id: string;
          p_items?: Json;
          p_merchant?: string;
          p_purchased_on?: string;
          p_receipt_id: string;
          p_total_minor?: number;
        };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        }[];
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: false;
          isSetofReturn: true;
        };
      };
      consume_rate_limit: {
        Args: { p_bucket: string; p_household_id: string };
        Returns: {
          allowed: boolean;
          hits: number;
          max_hits: number;
          retry_after_sec: number;
        }[];
      };
      consume_telegram_link_token: {
        Args: { p_telegram_user_id: number; p_telegram_username?: string; p_token: string };
        Returns: string;
      };
      create_household: {
        Args: {
          p_base_currency?: string;
          p_display_name: string;
          p_locale?: string;
          p_month_start_day?: number;
          p_name: string;
          p_time_zone?: string;
        };
        Returns: string;
      };
      create_household_invite: {
        Args: { p_household_id: string; p_ttl_hours?: number };
        Returns: {
          expires_at: string;
          invite_id: string;
          token: string;
        }[];
      };
      create_receipt: {
        Args: {
          p_household_id: string;
          p_image_hash: string;
          p_is_shared?: boolean;
          p_mime_type?: string;
          p_source?: string;
        };
        Returns: {
          account_id: string | null;
          confidence: number | null;
          created_at: string;
          currency: string | null;
          fiscal_number: string | null;
          household_id: string;
          id: string;
          image_hash: string;
          is_shared: boolean;
          merchant: string | null;
          mime_type: string | null;
          ocr_payload: Json | null;
          purchased_on: string | null;
          review: string[];
          saved_at: string | null;
          source: string;
          status: string;
          storage_path: string | null;
          total_minor: number | null;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'receipts';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_telegram_link_token: {
        Args: { p_household_id: string };
        Returns: {
          expires_at: string;
          token: string;
        }[];
      };
      create_transaction: {
        Args: {
          p_account_id: string;
          p_amount_minor: number;
          p_base_amount_minor?: number;
          p_category_id?: string;
          p_fx_rate?: number;
          p_fx_rate_source?: Database['public']['Enums']['fx_rate_source'];
          p_household_id: string;
          p_idempotency_key?: string;
          p_is_shared?: boolean;
          p_local_date?: string;
          p_merchant?: string;
          p_note?: string;
          p_occurred_at?: string;
          p_raw_input?: string;
          p_source?: Database['public']['Enums']['transaction_source'];
          p_type: Database['public']['Enums']['transaction_type'];
        };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      create_transfer: {
        Args: {
          p_from_account_id: string;
          p_from_amount_minor: number;
          p_fx_rate?: number;
          p_household_id: string;
          p_idempotency_key?: string;
          p_local_date?: string;
          p_note?: string;
          p_occurred_at?: string;
          p_raw_input?: string;
          p_source?: Database['public']['Enums']['transaction_source'];
          p_to_account_id: string;
          p_to_amount_minor?: number;
        };
        Returns: {
          created_at: string;
          deleted_at: string | null;
          from_account_id: string;
          from_amount_minor: number;
          fx_rate: number | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          local_date: string;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          source: Database['public']['Enums']['transaction_source'];
          to_account_id: string;
          to_amount_minor: number;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transfers';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      delete_household: { Args: { p_household_id: string }; Returns: undefined };
      delete_transaction: {
        Args: { p_transaction_id: string };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      delete_transfer: {
        Args: { p_transfer_id: string };
        Returns: {
          created_at: string;
          deleted_at: string | null;
          from_account_id: string;
          from_amount_minor: number;
          fx_rate: number | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          local_date: string;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          source: Database['public']['Enums']['transaction_source'];
          to_account_id: string;
          to_amount_minor: number;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transfers';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      discard_receipt: { Args: { p_receipt_id: string }; Returns: string };
      disconnect_bank_connection: { Args: { p_connection_id: string }; Returns: undefined };
      execute_destructive_action: {
        Args: {
          p_action: string;
          p_confirm_text?: string;
          p_household_id: string;
          p_targets?: string[];
        };
        Returns: Json;
      };
      execute_destructive_confirmation: {
        Args: { p_code?: string; p_confirmation_id: string; p_link_token?: string };
        Returns: Json;
      };
      find_similar_receipts: {
        Args: { p_receipt_id: string };
        Returns: {
          currency: string;
          id: string;
          match: string;
          merchant: string;
          purchased_on: string;
          saved_at: string;
          total_minor: number;
        }[];
      };
      get_destructive_challenge: { Args: { p_confirmation_id: string }; Returns: Json };
      issue_destructive_confirmation_plain: {
        Args: {
          p_action: string;
          p_code: string;
          p_household_id: string;
          p_link: string;
          p_preview: Json;
          p_targets: string[];
          p_user_id: string;
        };
        Returns: {
          confirmation_id: string;
          expires_at: string;
          resend_after: string;
        }[];
      };
      learn_merchant_rule: {
        Args: { p_category_id: string; p_household_id: string; p_pattern: string };
        Returns: {
          category_id: string;
          created_at: string;
          hits: number;
          household_id: string;
          id: string;
          pattern: string;
          source: string;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'merchant_rules';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      list_goals: {
        Args: { p_household_id: string };
        Returns: {
          account_id: string;
          archived_at: string;
          contributions: number;
          created_at: string;
          deadline: string;
          id: string;
          is_shared: boolean;
          last_contribution_on: string;
          name: string;
          priority: number;
          saved_minor: number;
          target_minor: number;
          user_id: string;
        }[];
      };
      lookup_ai_parse_cache: {
        Args: {
          p_content_hash: string;
          p_household_id: string;
          p_model: string;
          p_prompt_version: string;
          p_purpose: string;
          p_rules_version: string;
        };
        Returns: Json;
      };
      monobank_claim_imports: {
        Args: { p_interval_sec?: number; p_limit?: number };
        Returns: {
          account_external_id: string;
          connection_id: string;
          cursor_at: string;
          from_at: string;
          job_id: string;
          token: string;
        }[];
      };
      monobank_connection_token: { Args: { p_connection_id: string }; Returns: string };
      monobank_import_step: {
        Args: {
          p_cursor_at: string;
          p_done: boolean;
          p_error?: string;
          p_items: Json;
          p_job_id: string;
          p_retry_after_sec?: number;
        };
        Returns: Json;
      };
      monobank_set_webhook: {
        Args: { p_connection_id: string; p_error?: string; p_secret: string; p_status: string };
        Returns: undefined;
      };
      monobank_upsert_connection: {
        Args: { p_client: Json; p_household_id: string; p_token: string; p_user_id: string };
        Returns: string;
      };
      monobank_webhook: {
        Args: { p_account: string; p_item: Json; p_secret: string };
        Returns: Json;
      };
      my_households: {
        Args: Record<PropertyKey, never>;
        Returns: {
          base_currency: string;
          deleted_at: string;
          household_id: string;
          is_current: boolean;
          locale: string;
          month_start_day: number;
          name: string;
          role: Database['public']['Enums']['household_role'];
          time_zone: string;
        }[];
      };
      my_member_settings: {
        Args: { p_household_id: string };
        Returns: {
          default_account_id: string;
          display_name: string;
          notify_budget_telegram: boolean;
          notify_digest_telegram: boolean;
          notify_recurring_telegram: boolean;
          role: Database['public']['Enums']['household_role'];
        }[];
      };
      net_worth_series: {
        Args: { p_currency?: string; p_dates: string[]; p_household_id: string };
        Returns: {
          account_id: string;
          balance_minor: number;
          currency: string;
          on_date: string;
          value_minor: number;
        }[];
      };
      ops_health: { Args: Record<PropertyKey, never>; Returns: Json };
      ops_record_backup: {
        Args: { p_bytes: number; p_error?: string; p_object_path: string; p_status?: string };
        Returns: undefined;
      };
      period_summary: {
        Args: {
          p_account_id?: string;
          p_from: string;
          p_household_id: string;
          p_is_shared?: boolean;
          p_to: string;
        };
        Returns: {
          category_id: string;
          total_minor: number;
          tx_count: number;
          type: Database['public']['Enums']['transaction_type'];
        }[];
      };
      preview_destructive_action: {
        Args: { p_action: string; p_household_id: string; p_targets?: string[] };
        Returns: Json;
      };
      record_recurring_occurrence: {
        Args: {
          p_account_id?: string;
          p_amount_minor?: number;
          p_local_date?: string;
          p_occurrence_id: string;
        };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      recurring_commitments: {
        Args: { p_from: string; p_household_id: string; p_to: string };
        Returns: {
          amount_minor: number;
          base_amount_minor: number;
          category_id: string;
          currency: string;
          due_date: string;
          occurrence_id: string;
          payment_id: string;
          type: Database['public']['Enums']['transaction_type'];
        }[];
      };
      resolve_bank_duplicate: { Args: { p_action: string; p_item_id: string }; Returns: undefined };
      restore_household: { Args: { p_household_id: string }; Returns: undefined };
      revoke_household_invite: { Args: { p_invite_id: string }; Returns: undefined };
      set_ai_daily_limit: {
        Args: { p_household_id: string; p_limit_usd: number };
        Returns: undefined;
      };
      set_budget_limit: {
        Args: {
          p_amount_minor: number;
          p_category_id: string;
          p_household_id: string;
          p_month: string;
          p_warn_pct?: number;
        };
        Returns: {
          amount_minor: number;
          budget_id: string;
          month: string;
          warn_pct: number;
        }[];
      };
      set_budget_notifications: {
        Args: { p_enabled: boolean; p_household_id: string };
        Returns: undefined;
      };
      set_current_household: { Args: { p_household_id: string }; Returns: undefined };
      set_default_account: {
        Args: { p_account_id: string; p_household_id: string };
        Returns: undefined;
      };
      set_destructive_email_delivery: { Args: { p_enabled: boolean }; Returns: undefined };
      set_notification_prefs: {
        Args: {
          p_budget?: boolean;
          p_digest?: boolean;
          p_household_id: string;
          p_recurring?: boolean;
        };
        Returns: undefined;
      };
      set_receipt_parse: {
        Args: {
          p_confidence?: number;
          p_currency?: string;
          p_fiscal_number?: string;
          p_items?: Json;
          p_merchant?: string;
          p_ocr_payload?: Json;
          p_purchased_on?: string;
          p_receipt_id: string;
          p_review?: string[];
          p_status: string;
          p_total_minor?: number;
        };
        Returns: {
          account_id: string | null;
          confidence: number | null;
          created_at: string;
          currency: string | null;
          fiscal_number: string | null;
          household_id: string;
          id: string;
          image_hash: string;
          is_shared: boolean;
          merchant: string | null;
          mime_type: string | null;
          ocr_payload: Json | null;
          purchased_on: string | null;
          review: string[];
          saved_at: string | null;
          source: string;
          status: string;
          storage_path: string | null;
          total_minor: number | null;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'receipts';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      skip_recurring_occurrence: { Args: { p_occurrence_id: string }; Returns: undefined };
      store_ai_parse_cache: {
        Args: {
          p_content_hash: string;
          p_household_id: string;
          p_model: string;
          p_prompt_version: string;
          p_purpose: string;
          p_result: Json;
          p_rules_version: string;
          p_ttl_sec: number;
        };
        Returns: undefined;
      };
      touch_merchant_rule: { Args: { p_rule_id: string }; Returns: undefined };
      undo_last_action: {
        Args: { p_household_id: string };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      undo_last_entry: {
        Args: { p_household_id: string };
        Returns: {
          entity_id: string;
          entity_type: string;
        }[];
      };
      undo_transaction: {
        Args: { p_transaction_id: string };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      undo_transfer: {
        Args: { p_transfer_id: string };
        Returns: {
          created_at: string;
          deleted_at: string | null;
          from_account_id: string;
          from_amount_minor: number;
          fx_rate: number | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          local_date: string;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          source: Database['public']['Enums']['transaction_source'];
          to_account_id: string;
          to_amount_minor: number;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transfers';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      update_transaction: {
        Args: { p_patch: Json; p_transaction_id: string };
        Returns: {
          account_id: string;
          amount_minor: number;
          base_amount_minor: number;
          category_id: string | null;
          created_at: string;
          currency: string;
          deleted_at: string | null;
          fx_rate: number | null;
          fx_rate_date: string | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          is_shared: boolean;
          local_date: string;
          merchant: string | null;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          receipt_id: string | null;
          source: Database['public']['Enums']['transaction_source'];
          type: Database['public']['Enums']['transaction_type'];
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transactions';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
      update_transfer: {
        Args: { p_patch: Json; p_transfer_id: string };
        Returns: {
          created_at: string;
          deleted_at: string | null;
          from_account_id: string;
          from_amount_minor: number;
          fx_rate: number | null;
          fx_rate_source: Database['public']['Enums']['fx_rate_source'] | null;
          household_id: string;
          id: string;
          idempotency_key: string | null;
          local_date: string;
          note: string | null;
          occurred_at: string;
          raw_input: string | null;
          source: Database['public']['Enums']['transaction_source'];
          to_account_id: string;
          to_amount_minor: number;
          updated_at: string;
          user_id: string;
        };
        SetofOptions: {
          from: '*';
          to: 'transfers';
          isOneToOne: true;
          isSetofReturn: false;
        };
      };
    };
    Enums: {
      account_type: 'cash' | 'card' | 'bank' | 'savings' | 'debt';
      audit_channel: 'web' | 'telegram' | 'assistant' | 'system';
      category_kind: 'expense' | 'income';
      fx_rate_source: 'nbu' | 'manual';
      household_role: 'owner' | 'member';
      telegram_link_status: 'active' | 'revoked';
      transaction_source:
        'manual' | 'telegram_text' | 'receipt' | 'import' | 'telegram_voice' | 'recurring';
      transaction_type: 'expense' | 'income';
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

type DatabaseWithoutInternals = Omit<Database, '__InternalSupabase'>;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, 'public'>];

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Views'])[TableName] extends {
      Row: infer R;
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema['Tables'] & DefaultSchema['Views'])
    ? (DefaultSchema['Tables'] & DefaultSchema['Views'])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R;
      }
      ? R
      : never
    : never;

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Insert: infer I;
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I;
      }
      ? I
      : never
    : never;

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    keyof DefaultSchema['Tables'] | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables']
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions['schema']]['Tables'][TableName] extends {
      Update: infer U;
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema['Tables']
    ? DefaultSchema['Tables'][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U;
      }
      ? U
      : never
    : never;

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    keyof DefaultSchema['Enums'] | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums']
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions['schema']]['Enums'][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema['Enums']
    ? DefaultSchema['Enums'][DefaultSchemaEnumNameOrOptions]
    : never;

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    keyof DefaultSchema['CompositeTypes'] | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals;
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes']
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends { schema: keyof DatabaseWithoutInternals }
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions['schema']]['CompositeTypes'][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema['CompositeTypes']
    ? DefaultSchema['CompositeTypes'][PublicCompositeTypeNameOrOptions]
    : never;

export const Constants = {
  public: {
    Enums: {
      account_type: ['cash', 'card', 'bank', 'savings', 'debt'],
      audit_channel: ['web', 'telegram', 'assistant', 'system'],
      category_kind: ['expense', 'income'],
      fx_rate_source: ['nbu', 'manual'],
      household_role: ['owner', 'member'],
      telegram_link_status: ['active', 'revoked'],
      transaction_source: [
        'manual',
        'telegram_text',
        'receipt',
        'import',
        'telegram_voice',
        'recurring',
      ],
      transaction_type: ['expense', 'income'],
    },
  },
} as const;
