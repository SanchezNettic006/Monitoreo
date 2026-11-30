import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn } from 'typeorm';
import { Usuario } from './Usuario';
import { Departamento } from './Departamento';

/**
 * Permiso puntual (sin ser líder) para gestionar el calendario de descansos
 * de un departamento. Ej: Evelyn no es líder de PLIN, pero su líder casi
 * nunca está disponible, así que se le da acceso solo a "Calendario de mi
 * equipo" de PLIN, sin las demás capacidades de un líder (Mi equipo,
 * Empleados, Proyectos).
 */
@Entity('encargado_calendario')
export class EncargadoCalendario {
  @PrimaryGeneratedColumn()
  id!: number;

  @ManyToOne(() => Usuario)
  @JoinColumn({ name: 'usuario_id' })
  usuario!: Usuario;

  @Column({ name: 'usuario_id' })
  usuario_id!: number;

  @ManyToOne(() => Departamento)
  @JoinColumn({ name: 'departamento_id' })
  departamento!: Departamento;

  @Column({ name: 'departamento_id' })
  departamento_id!: number;

  @Column({ name: 'created_at', type: 'timestamp', default: () => 'CURRENT_TIMESTAMP' })
  created_at!: Date;
}
